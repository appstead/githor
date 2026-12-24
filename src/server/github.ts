// Pull requests on GitHub, through `gh`: one GraphQL request gives the counts of every tab and the pull requests of the
// one shown. Searched where the checkouts under the root come from (their owners).
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ChecksState, GhAccount, GhAccounts, MergeState, PrAction, PrRef, PrTab, PullRequest, ReviewState } from '../shared/api.js';
import { ApiError } from './errors.js';
import { why, type Runner } from './exec.js';
import { arr, obj, str } from './narrow.js';

export const TABS: readonly PrTab[] = ['assigned', 'review', 'mine', 'open', 'drafts'];

const TAB_QUALIFIER: Record<PrTab, string> = {
  assigned: 'assignee:@me',
  review: 'review-requested:@me',
  mine: 'author:@me',
  open: '',
  drafts: 'draft:true',
};

/** GitHub's search returns at most this many per request; the page says when there are more. */
const PAGE = 100;
/** Of failed checks an agent reads the end of each run's log, for a few runs, and never more than `LOGS_KEEP` in all. */
const LOG_RUNS = 5;
const RUN_LOG_LINES = 300;
const RUN_LOG_KEEP = 20_000;
export const LOGS_KEEP = 100_000;

const PR_FIELDS = `... on PullRequest {
  number title url isDraft updatedAt headRefName baseRefName mergeable mergeStateStatus reviewDecision isCrossRepository
  author { login }
  repository { name owner { login } }
  labels(first: 10) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(last: 1) { checkRunCount checkRunCountsByState { state count } statusContextCount statusContextCountsByState { state count } } } } } }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
}`;

export function searchQuery(tabs: readonly PrTab[], shown: PrTab): string {
  const vars = tabs.map((t) => `$q_${t}: String!`).join(', ');
  const counts = tabs.map((t) => `${t}: search(query: $q_${t}, type: ISSUE, first: 1) { issueCount }`).join('\n');
  return `query(${vars}) {\nviewer { login }\n${counts}\nitems: search(query: $q_${shown}, type: ISSUE, first: ${PAGE}) { issueCount nodes { ${PR_FIELDS} } }\n}`;
}

export function tabSearch(tab: PrTab, scope: string): string {
  return ['is:pr', 'is:open', 'archived:false', scope, TAB_QUALIFIER[tab], 'sort:updated-desc'].filter(Boolean).join(' ');
}

const REVIEW: Record<string, ReviewState> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'required' };
const CHECKS: Record<string, ChecksState> = { SUCCESS: 'passing', FAILURE: 'failing', ERROR: 'failing', PENDING: 'pending', EXPECTED: 'pending' };
const MERGE: Record<string, MergeState> = { MERGEABLE: 'mergeable', CONFLICTING: 'conflicting' };

/** How a check may end that is a failure of it. */
const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);

/** Of a commit's checks, GitHub Actions' and others': how many failed, of how many that were not skipped. */
function checkCounts(contexts: unknown): { failedChecks: number; totalChecks: number } {
  const c = obj(contexts);
  const byState = [...arr(c['checkRunCountsByState']), ...arr(c['statusContextCountsByState'])].map(obj);
  const failedChecks = byState.filter((s) => FAILED.has(str(s['state']))).reduce((n, s) => n + (Number(s['count']) || 0), 0);
  const skipped = byState.filter((s) => str(s['state']) === 'SKIPPED').reduce((n, s) => n + (Number(s['count']) || 0), 0);
  return { failedChecks, totalChecks: Math.max((Number(c['checkRunCount']) || 0) + (Number(c['statusContextCount']) || 0) - skipped, 0) };
}

export interface SearchResult {
  viewer: string;
  counts: Record<PrTab, number>;
  total: number;
  items: PullRequest[];
}

/** gh's JSON, narrowed: a node that is not a pull request (it cannot be, but the type allows it) is left out. */
export function parseSearch(json: unknown, localOf: (owner: string, name: string) => string | null): SearchResult {
  const data = obj(obj(json)['data']);
  const viewer = str(obj(data['viewer'])['login']);
  const counts = Object.fromEntries(TABS.map((t) => [t, Number(obj(data[t])['issueCount']) || 0])) as Record<PrTab, number>;
  const items = obj(data['items']);
  const prs = arr(items['nodes']).flatMap((n): PullRequest[] => {
    const p = obj(n);
    const repo = obj(p['repository']);
    const owner = str(obj(repo['owner'])['login']);
    const name = str(repo['name']);
    const number = Number(p['number']);
    if (!owner || !name || !Number.isInteger(number)) return [];
    const rollup = obj(obj(obj(arr(obj(p['commits'])['nodes'])[0])['commit'])['statusCheckRollup']);
    return [
      {
        owner,
        repo: name,
        number,
        title: str(p['title']),
        url: str(p['url']),
        author: str(obj(p['author'])['login']) || 'ghost',
        draft: p['isDraft'] === true,
        review: REVIEW[str(p['reviewDecision'])] ?? 'none',
        checks: CHECKS[str(rollup['state'])] ?? 'none',
        ...checkCounts(rollup['contexts']),
        merge: MERGE[str(p['mergeable'])] ?? 'unknown',
        behind: str(p['mergeStateStatus']) === 'BEHIND',
        asked: Boolean(viewer) && arr(obj(p['reviewRequests'])['nodes']).some((n2) => str(obj(obj(n2)['requestedReviewer'])['login']) === viewer),
        labels: arr(obj(p['labels'])['nodes']).map((l) => str(obj(l)['name'])).filter(Boolean),
        updatedAt: str(p['updatedAt']),
        head: str(p['headRefName']),
        base: str(p['baseRefName']),
        fork: p['isCrossRepository'] === true,
        local: localOf(owner, name),
      },
    ];
  });
  return { viewer, counts, total: Number(items['issueCount']) || prs.length, items: prs };
}

export interface PrDetails {
  title: string;
  url: string;
  head: string;
  base: string;
  fork: boolean;
}

export function parseView(json: unknown): PrDetails {
  const o = obj(json);
  const d = { title: str(o['title']), url: str(o['url']), head: str(o['headRefName']), base: str(o['baseRefName']), fork: o['isCrossRepository'] === true };
  if (!d.url || !d.head || !d.base) throw new ApiError('gh_failed', 'gh pr view gave no branch');
  return d;
}

const NAME = /^[A-Za-z0-9_.-]+$/;

/** A reference the page sent, checked before it reaches a command line. */
export function checkRef(pr: PrRef): PrRef {
  if (!NAME.test(pr.owner) || !NAME.test(pr.repo) || !Number.isInteger(pr.number) || pr.number <= 0) throw new ApiError('bad_pr', 'not a pull request reference');
  return pr;
}

/** The workflow runs of a pull request's failed checks, from the links `gh pr checks --json` gives. */
export function failedRuns(json: unknown): string[] {
  const ids = arr(json).flatMap((c) => {
    const check = obj(c);
    if (!['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(str(check['state']).toUpperCase())) return [];
    const m = /\/actions\/runs\/(\d+)/.exec(str(check['link']));
    return m ? [m[1]!] : [];
  });
  return [...new Set(ids)];
}

/** The accounts in `gh auth status --json hosts`: each host's, the active first. */
export function parseAccounts(json: unknown): GhAccount[] {
  const hosts = obj(obj(json)['hosts']);
  const all = Object.values(hosts).flatMap((list) =>
    arr(list).flatMap((a): GhAccount[] => {
      const o = obj(a);
      const host = str(o['host']);
      const login = str(o['login']);
      return host && login ? [{ host, login, active: o['active'] === true, ok: str(o['state']) === 'success' }] : [];
    })
  );
  return all.sort((a, b) => a.host.localeCompare(b.host) || Number(b.active) - Number(a.active) || a.login.localeCompare(b.login));
}

/** Where `gh` keeps its accounts: `GH_CONFIG_DIR`, else the XDG config folder's `gh`, else the platform's own. */
export function ghHostsFile(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string {
  if (env['GH_CONFIG_DIR']) return path.join(env['GH_CONFIG_DIR'], 'hosts.yml');
  if (env['XDG_CONFIG_HOME']) return path.join(env['XDG_CONFIG_HOME'], 'gh', 'hosts.yml');
  if (platform === 'win32' && env['AppData']) return path.join(env['AppData'], 'GitHub CLI', 'hosts.yml');
  return path.join(home, '.config', 'gh', 'hosts.yml');
}

/** Changes when `gh` signs in, out or switches: the time and size of its hosts file. */
async function hostsStamp(): Promise<string> {
  const s = await fs.stat(ghHostsFile(process.env, os.homedir(), process.platform)).catch(() => null);
  return s ? `${s.mtimeMs}:${s.size}` : 'none';
}

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
/** A GitHub login: letters, digits and single hyphens, never first. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export interface GitHubDeps {
  runner: Runner;
  cwd: string;
  /** What changes when gh's accounts do; the accounts are asked again only then (`gh auth status` goes to GitHub). */
  accountsStamp?: () => Promise<string>;
}

export class GitHub {
  readonly #runner: Runner;
  readonly #cwd: string;
  readonly #ownerKind = new Map<string, 'user' | 'org'>();
  readonly #stamp: () => Promise<string>;
  #cache: { key: string; at: number; result: SearchResult } | null = null;
  #accounts: { stamp: string; value: Promise<GhAccounts> } | null = null;

  constructor({ runner, cwd, accountsStamp = hostsStamp }: GitHubDeps) {
    this.#runner = runner;
    this.#cwd = cwd;
    this.#stamp = accountsStamp;
  }

  /** gh's accounts as they are now: read again once its hosts file changed, so a switch in a terminal shows. */
  async accounts(): Promise<GhAccounts> {
    const stamp = await this.#stamp();
    if (this.#accounts?.stamp !== stamp) this.#accounts = { stamp, value: this.#readAccounts() };
    return this.#accounts.value;
  }

  async #readAccounts(): Promise<GhAccounts> {
    // It exits 1 when an account's token no longer works, and still prints them all.
    const r = await this.#gh(['auth', 'status', '--json', 'hosts'], { timeoutMs: 20_000 });
    try {
      return { accounts: parseAccounts(JSON.parse(r.stdout) as unknown) };
    } catch {
      return { accounts: [], error: why(r) || 'gh auth status gave no accounts' };
    }
  }

  /** Makes another account of a host the active one, for every gh on this machine, as `gh auth switch` does. */
  async switchAccount({ host, login }: { host: string; login: string }): Promise<GhAccounts> {
    if (!HOST.test(host) || !LOGIN.test(login)) throw new ApiError('bad_account', 'not an account of gh');
    const known = (await this.accounts()).accounts.find((a) => a.host === host && a.login === login);
    if (!known) throw new ApiError('bad_account', `gh is not signed in to ${login} on ${host}`);
    if (!known.active) {
      const r = await this.#gh(['auth', 'switch', '--hostname', host, '--user', login], { timeoutMs: 20_000 });
      if (r.code !== 0) throw new ApiError('gh_failed', why(r));
    }
    this.#accounts = null;
    this.#cache = null;
    return this.accounts();
  }

  /** The login the searches run as: part of what a cached search is for. */
  async #viewer(): Promise<string> {
    return (await this.accounts()).accounts.find((a) => a.active && a.host === 'github.com')?.login ?? '';
  }

  #gh(args: readonly string[], opts: { cwd?: string; timeoutMs?: number } = {}): ReturnType<Runner['run']> {
    return this.#runner.run('gh', args, { cwd: opts.cwd ?? this.#cwd, timeoutMs: opts.timeoutMs ?? 60_000 });
  }

  async #json(args: readonly string[]): Promise<unknown> {
    const r = await this.#gh(args);
    if (r.code !== 0) throw new ApiError('gh_failed', why(r));
    try {
      return JSON.parse(r.stdout) as unknown;
    } catch (e) {
      throw new Error(`gh ${args[0] ?? ''} gave no JSON`, { cause: e });
    }
  }

  async status(): Promise<{ ok: boolean; user: string | null; error?: string }> {
    const r = await this.#gh(['api', 'user', '--jq', '.login'], { timeoutMs: 15_000 });
    return r.code === 0 ? { ok: true, user: r.stdout.trim() || null } : { ok: false, user: null, error: why(r) };
  }

  /** `user:` or `org:` for each owner: GitHub's search takes one or the other. */
  async #scope(owners: readonly string[]): Promise<string> {
    const unknown = owners.filter((o) => !this.#ownerKind.has(o) && NAME.test(o));
    if (unknown.length) {
      const fields = unknown.map((o, i) => `o${i}: repositoryOwner(login: ${JSON.stringify(o)}) { __typename }`).join('\n');
      const data = obj(obj(await this.#json(['api', 'graphql', '-f', `query=query {\n${fields}\n}`]))['data']);
      unknown.forEach((o, i) => this.#ownerKind.set(o, str(obj(data[`o${i}`])['__typename']) === 'User' ? 'user' : 'org'));
    }
    return owners.filter((o) => this.#ownerKind.has(o)).map((o) => `${this.#ownerKind.get(o)}:${o}`).join(' ');
  }

  async pulls({ tab, owners, refresh, localOf }: { tab: PrTab; owners: readonly string[]; refresh: boolean; localOf: (owner: string, name: string) => string | null }): Promise<SearchResult> {
    if (!owners.length) throw new ApiError('no_owners', 'no repository under the root folder has its origin on github.com');
    const key = `${await this.#viewer()} ${tab} ${owners.join(',')}`;
    // Switching tabs back and forth within a few seconds needs no new search.
    if (!refresh && this.#cache && this.#cache.key === key && Date.now() - this.#cache.at < 15_000) return this.#cache.result;
    const scope = await this.#scope(owners);
    const args = ['api', 'graphql', '-f', `query=${searchQuery(TABS, tab)}`, ...TABS.flatMap((t) => ['-f', `q_${t}=${tabSearch(t, scope)}`])];
    const result = parseSearch(await this.#json(args), localOf);
    this.#cache = { key, at: Date.now(), result };
    return result;
  }

  /** `cwd`: the checkout, for `checkout`; every other action names its repository. */
  async action({ pr, action, cwd }: { pr: PrRef; action: PrAction; cwd: string | null }): Promise<string> {
    const { owner, repo, number } = checkRef(pr);
    const R = ['-R', `${owner}/${repo}`];
    const n = String(number);
    const run = async (args: readonly string[], done: string, where?: string): Promise<string> => {
      const r = await this.#gh(args, { ...(where && { cwd: where }), timeoutMs: 120_000 });
      if (r.code !== 0) throw new ApiError('gh_failed', why(r));
      this.#cache = null;
      return done;
    };
    switch (action) {
      case 'checkout':
        if (!cwd) throw new ApiError('no_checkout', `no checkout of ${owner}/${repo} under the root folder`);
        return run(['pr', 'checkout', n], `checked out #${n}`, cwd);
      case 'update-branch':
        return run(['pr', 'update-branch', n, ...R], `#${n} is up to date with its base`);
      case 'ready':
        return run(['pr', 'ready', n, ...R], `#${n} is ready for review`);
      case 'draft':
        return run(['pr', 'ready', '--undo', n, ...R], `#${n} is a draft again`);
      case 'rerun-failed': {
        // gh pr checks exits 1 when a check failed, with its JSON on stdout all the same.
        const runs = failedRuns(await this.#checksAnyway(n, R));
        if (!runs.length) throw new ApiError('nothing_to_rerun', `#${n} has no failed GitHub Actions run to re-run`);
        for (const id of runs) await run(['run', 'rerun', id, '--failed', ...R], '');
        return `re-running ${runs.length} failed run${runs.length === 1 ? '' : 's'} of #${n}`;
      }
      default: {
        const never: never = action;
        throw new ApiError('bad_action', `unknown action ${String(never)}`);
      }
    }
  }

  async #checksAnyway(n: string, R: readonly string[]): Promise<unknown> {
    const r = await this.#gh(['pr', 'checks', n, ...R, '--json', 'name,state,link']);
    try {
      return JSON.parse(r.stdout) as unknown;
    } catch {
      throw new ApiError('gh_failed', why(r));
    }
  }

  /** One pull request, for an agent's run: where its branch is and what it merges into. */
  async view(pr: PrRef): Promise<PrDetails> {
    const { owner, repo, number } = checkRef(pr);
    return parseView(await this.#json(['pr', 'view', String(number), '-R', `${owner}/${repo}`, '--json', 'title,url,headRefName,baseRefName,isCrossRepository']));
  }

  /** A pull request as its text is written from: its title, description, commits and diff. */
  async forWriting(pr: PrRef): Promise<{ title: string; body: string; url: string; head: string; base: string; commits: string; diff: string }> {
    const { owner, repo, number } = checkRef(pr);
    const R = ['-R', `${owner}/${repo}`];
    const [view, diff] = await Promise.all([this.#json(['pr', 'view', String(number), ...R, '--json', 'title,body,url,headRefName,baseRefName,commits']), this.#gh(['pr', 'diff', String(number), ...R], { timeoutMs: 120_000 })]);
    if (diff.code !== 0) throw new ApiError('gh_failed', why(diff));
    const o = obj(view);
    const commits = (Array.isArray(o['commits']) ? o['commits'] : []).map((c) => {
      const x = obj(c);
      return `- ${str(x['messageHeadline'])}${str(x['messageBody']) ? `\n  ${str(x['messageBody']).split('\n').join('\n  ')}` : ''}`;
    });
    return { title: str(o['title']), body: str(o['body']), url: str(o['url']), head: str(o['headRefName']), base: str(o['baseRefName']), commits: commits.join('\n'), diff: diff.stdout };
  }

  async editText(pr: PrRef, { title, body }: { title: string; body: string }): Promise<void> {
    const { owner, repo, number } = checkRef(pr);
    const r = await this.#runner.run('gh', ['pr', 'edit', String(number), '-R', `${owner}/${repo}`, '--title', title, '--body-file', '-'], { cwd: this.#cwd, input: body, timeoutMs: 60_000 });
    if (r.code !== 0) throw new ApiError('gh_failed', why(r));
    this.#cache = null;
  }

  /** The open pull request whose head is this branch of the repository; null: none. */
  async openPrOf({ owner, name, head }: { owner: string; name: string; head: string }): Promise<string | null> {
    const list = await this.#json(['pr', 'list', '-R', `${owner}/${name}`, '--head', head, '--state', 'open', '--json', 'url', '--limit', '1']);
    return Array.isArray(list) && list.length ? str(obj(list[0])['url']) || null : null;
  }

  async create({ owner, name, base, head, title, body, draft }: { owner: string; name: string; base: string; head: string; title: string; body: string; draft: boolean }): Promise<string> {
    const args = ['pr', 'create', '-R', `${owner}/${name}`, '--base', base, '--head', head, '--title', title, '--body-file', '-', ...(draft ? ['--draft'] : [])];
    const r = await this.#runner.run('gh', args, { cwd: this.#cwd, input: body, timeoutMs: 120_000 });
    if (r.code !== 0) throw new ApiError('gh_failed', why(r));
    this.#cache = null;
    const url = r.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('https://')).pop();
    if (!url) throw new ApiError('gh_failed', 'gh pr create gave no link');
    return url;
  }

  /** The log of a pull request's failed checks, for an agent that fixes them: the end of each failed job's log. */
  async failedLogs(pr: PrRef): Promise<string> {
    const { owner, repo, number } = checkRef(pr);
    const R = ['-R', `${owner}/${repo}`];
    const runs = failedRuns(await this.#checksAnyway(String(number), R));
    const logs = await Promise.all(
      runs.slice(0, LOG_RUNS).map(async (id) => (await this.#gh(['run', 'view', id, '--log-failed', ...R], { timeoutMs: 120_000 })).stdout.split('\n').slice(-RUN_LOG_LINES).join('\n').slice(-RUN_LOG_KEEP))
    );
    const more = runs.length > LOG_RUNS ? [`(${runs.length - LOG_RUNS} more failed runs left out)`] : [];
    return [...more, ...logs].join('\n\n').slice(0, LOGS_KEEP);
  }
}
