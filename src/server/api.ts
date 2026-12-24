// The page's requests: each method's params narrowed from the request body, then answered by the modules.
import type { AgentKind, AgentOptions, CleanCandidate, Method, Methods, OpenApp, PrAction, PrRef, PrTab, Tools } from '../shared/api.js';
import { narrowPrefs } from '../shared/prefs.js';
import type { Agents } from './agents.js';
import type { Authoring } from './authoring.js';
import type { Checkouts } from './checkouts.js';
import { ApiError } from './errors.js';
import type { GitHub } from './github.js';
import { TABS } from './github.js';
import { obj } from './narrow.js';
import type { NewsReader } from './news.js';
import type { Opener } from './opener.js';
import type { PrefsStore } from './prefs.js';

export type Handlers = { [M in Method]: (params: unknown) => Promise<Methods[M]['result']> };

function str(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v !== 'string' || !v || v.length > 300) throw new ApiError('bad_params', `${key} is missing`);
  return v;
}
const bool = (p: Record<string, unknown>, key: string): boolean => p[key] === true;
/** What cannot be undone runs only with the page's `confirmed: true`: refused here, before any module is asked. */
function confirmed(p: Record<string, unknown>, what: string): true {
  if (p['confirmed'] !== true) throw new ApiError('needs_confirmation', `${what} needs your confirmation`);
  return true;
}
/** A text the page wrote (a message, a description): may be long, and empty when `empty`. */
function text(p: Record<string, unknown>, key: string, { max, empty = false }: { max: number; empty?: boolean }): string {
  const v = p[key];
  if (typeof v !== 'string' || v.length > max || (!empty && !v.trim())) throw new ApiError('bad_params', `${key} is missing or too long`);
  return v;
}
function paths(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 5000 || v.some((x) => typeof x !== 'string' || !x || x.length > 4096)) throw new ApiError('bad_params', 'paths is not a list of files');
  return v as string[];
}
function options(v: unknown): AgentOptions {
  const o = obj(v);
  return { model: str(o, 'model'), effort: oneOf(o, 'effort', ['low', 'medium', 'high', 'xhigh', 'max'] as const) };
}
function oneOf<T extends string>(p: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const v = p[key];
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new ApiError('bad_params', `${key} is not one of ${allowed.join(', ')}`);
  return v as T;
}
function prRef(v: unknown): PrRef {
  const p = obj(v);
  return { owner: str(p, 'owner'), repo: str(p, 'repo'), number: Number(p['number']) };
}
function candidates(v: unknown): CleanCandidate[] {
  if (!Array.isArray(v) || v.length > 1000) throw new ApiError('bad_params', 'items is not a list');
  return v.map((i) => {
    const p = obj(i);
    const unique = p['unique'];
    if (unique !== null && !(Number.isInteger(unique) && (unique as number) >= 0)) throw new ApiError('bad_params', 'unique is not a count');
    return { repo: str(p, 'repo'), branch: str(p, 'branch'), why: oneOf(p, 'why', ['merged', 'gone'] as const), unique: unique as number | null };
  });
}

const OPEN_APPS: readonly OpenApp[] = ['finder', 'terminal', 'editor'];
const PR_ACTIONS: readonly PrAction[] = ['checkout', 'update-branch', 'rerun-failed', 'ready', 'draft'];
const KINDS: readonly AgentKind[] = ['review', 'fix-checks', 'resolve-conflict'];
/** What the outside world changes when it runs: the page asks before each. */
const CONFIRMED_ACTIONS: readonly PrAction[] = ['update-branch', 'rerun-failed', 'ready', 'draft'];

export interface HandlerDeps {
  root: string;
  version: string;
  checkouts: Checkouts;
  github: GitHub;
  agents: Agents;
  authoring: Authoring;
  opener: Opener;
  /** `refresh`: looked for again now, not as of a minute ago. */
  tools: (refresh: boolean) => Promise<Tools>;
  prefs: PrefsStore;
  /** Told when a pull request changed here, so that what asks your review is searched again. */
  news: Pick<NewsReader, 'forget'>;
}

export function handlers({ root, version, checkouts, github, agents, authoring, opener, tools, prefs, news }: HandlerDeps): Handlers {
  return {
    overview: async (p) => {
      const [t, kept] = await Promise.all([tools(bool(obj(p), 'refresh')), prefs.load()]);
      return { root, version, tools: t, prefs: kept };
    },
    setPrefs: async (p) => {
      const kept = narrowPrefs(obj(p)['prefs']);
      await prefs.save(kept);
      return kept;
    },
    checkouts: async () => {
      const repos = await checkouts.list();
      return { repos, at: new Date().toISOString(), fetchedAt: await checkouts.fetchedAt() };
    },
    branches: async (p) => {
      const repo = str(obj(p), 'repo');
      const [list, tasks] = await Promise.all([checkouts.branches(repo), agents.tasksIn(repo)]);
      return list.map((b) => ({ ...b, ...(tasks.has(b.name) && { task: tasks.get(b.name)! }) }));
    },
    fetchAll: async () => checkouts.fetchAll(),
    updateRepo: async (p) => checkouts.updateRepo(str(obj(p), 'repo')),
    pushRepo: async (p) => checkouts.pushRepo(str(obj(p), 'repo'), confirmed(obj(p), 'pushing')),
    updateMain: async () => checkouts.updateMain(),
    cleanCandidates: async () => checkouts.cleanCandidates(),
    cleanBranches: async (p) => checkouts.cleanBranches(candidates(obj(p)['items']), confirmed(obj(p), 'deleting branches')),
    checkout: async (p) => checkouts.checkout(str(obj(p), 'repo'), str(obj(p), 'branch')),
    deleteBranch: async (p) => {
      const o = obj(p);
      return checkouts.deleteBranch({ repo: str(o, 'repo'), branch: str(o, 'branch'), force: bool(o, 'force'), confirmed: confirmed(o, 'deleting a branch') });
    },
    open: async (p) => {
      const o = obj(p);
      await checkouts.ensureRead();
      await opener.open({ app: oneOf(o, 'app', OPEN_APPS), dir: checkouts.path(str(o, 'repo')) });
      return null;
    },
    pulls: async (p) => {
      const o = obj(p);
      await checkouts.ensureRead();
      const owners = checkouts.githubOwners();
      const r = await github.pulls({ tab: oneOf(o, 'tab', TABS as readonly PrTab[]), owners, refresh: bool(o, 'refresh'), localOf: (ow, n) => checkouts.localOf(ow, n) });
      return { counts: r.counts, total: r.total, items: r.items, owners, at: new Date().toISOString() };
    },
    prAction: async (p) => {
      const o = obj(p);
      const pr = prRef(o['pr']);
      const action = oneOf(o, 'action', PR_ACTIONS);
      if (CONFIRMED_ACTIONS.includes(action)) confirmed(o, 'changing the pull request on GitHub');
      await checkouts.ensureRead();
      const local = checkouts.localOf(pr.owner, pr.repo);
      const act = () => github.action({ pr, action, cwd: local ? checkouts.path(local) : null });
      // A checkout switches the branch of the user's working tree: a write to that repository like any other.
      const message = await (action === 'checkout' && local ? checkouts.write(local, act) : act());
      news.forget();
      return { message };
    },
    scenarios: async () => agents.scenarios(),
    startAgent: async (p) => {
      const o = obj(p);
      await checkouts.ensureRead();
      return agents.start({ pr: prRef(o['pr']), kind: oneOf(o, 'kind', KINDS), scenario: typeof o['scenario'] === 'string' && o['scenario'] ? o['scenario'] : null, options: options(o['options']) });
    },
    runs: async () => agents.list(),
    runLog: async (p) => agents.log(str(obj(p), 'id'), Number(obj(p)['from']) || 0),
    stopRun: async (p) => (await agents.stop(str(obj(p), 'id')), null),
    pushRun: async (p) => agents.push(str(obj(p), 'id'), confirmed(obj(p), 'pushing')),
    dismissRun: async (p) => (agents.dismiss(str(obj(p), 'id')), null),
    accounts: async () => github.accounts(),
    switchAccount: async (p) => {
      const o = obj(p);
      return github.switchAccount({ host: str(o, 'host'), login: str(o, 'login') });
    },
    changes: async (p) => authoring.changes(str(obj(p), 'repo')),
    suggestCommit: async (p) => {
      const o = obj(p);
      return authoring.suggestCommit({ repo: str(o, 'repo'), paths: paths(o['paths']), options: options(o['options']) });
    },
    commit: async (p) => {
      const o = obj(p);
      const push = bool(o, 'push');
      return authoring.commit({ repo: str(o, 'repo'), paths: paths(o['paths']), message: text(o, 'message', { max: 20_000 }), push, confirmed: push ? confirmed(o, 'pushing') : bool(o, 'confirmed') });
    },
    prDraft: async (p) => {
      const o = obj(p);
      return authoring.prDraft({ repo: str(o, 'repo'), branch: str(o, 'branch'), base: typeof o['base'] === 'string' && o['base'] ? str(o, 'base') : null, write: bool(o, 'write'), options: options(o['options']) });
    },
    createPr: async (p) => {
      const o = obj(p);
      return authoring.createPr({ repo: str(o, 'repo'), branch: str(o, 'branch'), base: str(o, 'base'), title: text(o, 'title', { max: 300 }), body: text(o, 'body', { max: 65_000, empty: true }), draft: bool(o, 'draft'), confirmed: confirmed(o, 'creating a pull request (it pushes the branch)') });
    },
    describePr: async (p) => authoring.describePr({ pr: prRef(obj(p)['pr']), options: options(obj(p)['options']) }),
    updatePr: async (p) => {
      const o = obj(p);
      return authoring.updatePr({ pr: prRef(o['pr']), title: text(o, 'title', { max: 300 }), body: text(o, 'body', { max: 65_000, empty: true }), confirmed: confirmed(o, 'changing a pull request on GitHub') });
    },
    rebase: async (p) => {
      const o = obj(p);
      return agents.rebase({ repo: str(o, 'repo'), branch: str(o, 'branch'), options: options(o['options']) });
    },
  };
}
