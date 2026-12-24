// The repositories under the root folder: what git says of each, and what can be done to them. Reads run in parallel
// (bounded); writes to one repository run one at a time.
import fs from 'node:fs';
import path from 'node:path';

import type { Branch, Changes, CleanCandidate, Remote, Repo, RepoOutcome } from '../shared/api.js';
import { ApiError } from './errors.js';
import { KeyedQueue, limit, why, type Runner } from './exec.js';

const NETWORK_MS = 120_000;

/** What `git status --porcelain=v2 --branch` says, without the repository's name, default branch and remote. */
export type Status = Pick<Repo, 'branch' | 'head' | 'upstream' | 'ahead' | 'behind' | 'gone' | 'changes'>;

export function parseStatus(text: string): Status {
  const s: Status = { branch: null, head: '', upstream: null, ahead: 0, behind: 0, gone: false, changes: { staged: 0, modified: 0, untracked: 0, conflicted: 0 } };
  let ab = false;
  const c: Changes = s.changes;
  for (const line of text.split('\n')) {
    if (line.startsWith('# branch.oid ')) s.head = line.slice(13, 20);
    else if (line.startsWith('# branch.head ')) s.branch = line.slice(14) === '(detached)' ? null : line.slice(14);
    else if (line.startsWith('# branch.upstream ')) s.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /^\+(\d+) -(\d+)$/.exec(line.slice(12));
      if (m) {
        ab = true;
        s.ahead = Number(m[1]);
        s.behind = Number(m[2]);
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      if (line[2] !== '.') c.staged++;
      if (line[3] !== '.') c.modified++;
    } else if (line.startsWith('u ')) c.conflicted++;
    else if (line.startsWith('? ')) c.untracked++;
  }
  // git leaves out branch.ab when the upstream is set but its ref is gone.
  s.gone = s.upstream !== null && !ab;
  return s;
}

const BRANCH_FORMAT = ['%(refname:short)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(HEAD)', '%(committerdate:unix)'].join('%09');

export function parseBranches(text: string, merged: ReadonlySet<string>): Branch[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name = '', upstream = '', track = '', head = '', date = '0'] = line.split('\t');
      const n = (re: RegExp): number => Number(re.exec(track)?.[1] ?? 0);
      return { name, current: head === '*', upstream: upstream || null, gone: track === 'gone', ahead: n(/ahead (\d+)/), behind: n(/behind (\d+)/), merged: merged.has(name), unique: null, committedAt: Number(date) || 0 };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** `git@github.com:o/r.git`, `https://github.com/o/r`, `ssh://git@host/o/r.git`; an alias host (`github.com-work`) counts as its forge. */
export function parseRemote(url: string): Remote | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const host = m[1]!.replace(/^(github\.com)-.*$/, '$1');
  return { host, owner: m[2]!, name: m[3]! };
}

/** A push of a branch where it goes already, or to origin under its own name when it goes nowhere yet. */
export const pushArgs = (branch: string, { upstream, gone }: Pick<Repo, 'upstream' | 'gone'>): string[] => (upstream && !gone ? ['push', '--quiet'] : ['push', '--quiet', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);

export interface CheckoutsDeps {
  root: string;
  runner: Runner;
}

export class Checkouts {
  readonly #root: string;
  readonly #git: (repo: string, args: readonly string[], timeoutMs?: number, more?: { input?: string; env?: Readonly<Record<string, string>> }) => ReturnType<Runner['run']>;
  readonly #reads = limit(8);
  readonly #writes = new KeyedQueue();
  /** The last read of each repository, for actions on many: their default branches and remotes. */
  #last = new Map<string, Repo>();

  constructor({ root, runner }: CheckoutsDeps) {
    this.#root = root;
    this.#git = (repo, args, timeoutMs, more) => runner.run('git', args, { cwd: path.join(root, repo), ...(timeoutMs && { timeoutMs }), ...more });
  }

  get root(): string {
    return this.#root;
  }

  /** Folders right under the root with a `.git` (a folder, or a file for a worktree), by name. */
  async discover(): Promise<string[]> {
    const entries = await fs.promises.readdir(this.#root, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    const found = await Promise.all(dirs.map(async (d) => ((await fs.promises.stat(path.join(this.#root, d.name, '.git')).catch(() => null)) ? d.name : null)));
    return found.filter((n): n is string => n !== null).sort((a, b) => a.localeCompare(b));
  }

  async list(): Promise<Repo[]> {
    const names = await this.discover();
    const repos = await Promise.all(names.map((n) => this.#reads(() => this.#read(n))));
    this.#last = new Map(repos.map((r) => [r.name, r]));
    return repos;
  }

  async #read(name: string): Promise<Repo> {
    const [status, head, url] = await Promise.all([
      this.#git(name, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal']),
      this.#git(name, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']),
      this.#git(name, ['config', '--get', 'remote.origin.url']),
    ]);
    const remote = url.code === 0 ? parseRemote(url.stdout) : null;
    if (status.code !== 0) return { name, ...parseStatus(''), defaultBranch: null, remote, error: why(status) };
    const defaultBranch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : await this.#guessDefault(name);
    return { name, ...parseStatus(status.stdout), defaultBranch, remote };
  }

  async #guessDefault(name: string): Promise<string | null> {
    for (const b of ['main', 'master']) if ((await this.#git(name, ['show-ref', '--verify', '--quiet', `refs/heads/${b}`])).code === 0) return b;
    return null;
  }

  /** A name the page sent: only a repository under the root, never a path. `fresh`: read now, for a write. */
  async #known(repo: string, fresh = false): Promise<Repo> {
    const cached = this.#last.get(repo);
    if (cached && !fresh) return cached;
    if (!cached && !(await this.discover()).includes(repo)) throw new ApiError('no_repo', `${repo} is not a repository under ${this.#root}`);
    const r = await this.#read(repo);
    this.#last.set(repo, r);
    return r;
  }

  /** A repository the page named, read now: for what writes to it. */
  repo(name: string): Promise<Repo> {
    return this.#known(name, true);
  }

  /** git in a repository `repo` has checked; `input` goes to its stdin. */
  git(repo: string, args: readonly string[], opts: { timeoutMs?: number; input?: string; env?: Readonly<Record<string, string>> } = {}): ReturnType<Runner['run']> {
    if (!this.#last.has(repo)) throw new ApiError('no_repo', `${repo} is not a repository under ${this.#root}`);
    const { timeoutMs, ...more } = opts;
    return this.#git(repo, args, timeoutMs, more);
  }

  /** What writes to one repository, after the writes before it there. */
  write<T>(repo: string, fn: () => Promise<T>): Promise<T> {
    return this.#writes.run(repo, fn);
  }

  path(repo: string): string {
    if (!this.#last.has(repo)) throw new ApiError('no_repo', `${repo} is not a repository under ${this.#root}`);
    return path.join(this.#root, repo);
  }

  async branches(repo: string): Promise<Branch[]> {
    const r = await this.#known(repo);
    const base = r.defaultBranch;
    const [refs, merged] = await Promise.all([
      this.#git(repo, ['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads']),
      base ? this.#git(repo, ['branch', '--format=%(refname:short)', '--merged', (await this.#hasRef(repo, `refs/remotes/origin/${base}`)) ? `origin/${base}` : base]) : null,
    ]);
    if (refs.code !== 0) throw new ApiError('git_failed', `${repo}: ${why(refs)}`);
    const mergedSet = new Set(merged && merged.code === 0 ? merged.stdout.split('\n').filter((b) => b && b !== base) : []);
    // Only a gone branch may hold work that is nowhere else: the page says how much before you delete it.
    return Promise.all(parseBranches(refs.stdout, mergedSet).map(async (b) => (b.gone && !b.merged && base ? { ...b, unique: await this.#reads(() => this.#unique(repo, base, b.name)) } : b)));
  }

  /** When the repository fetched longest ago was fetched (git writes FETCH_HEAD then); null: none ever was. */
  async fetchedAt(): Promise<string | null> {
    const times = await Promise.all([...this.#last.values()].map((r) => fs.promises.stat(path.join(this.#root, r.name, '.git', 'FETCH_HEAD')).then((s) => s.mtimeMs, () => null)));
    const known = times.filter((t): t is number => t !== null);
    return known.length ? new Date(Math.min(...known)).toISOString() : null;
  }

  /** The current branch to origin as it is: never forced, so a push that would drop commits is refused by git. */
  async pushRepo(repo: string, confirmed: boolean): Promise<RepoOutcome> {
    if (!confirmed) throw new ApiError('needs_confirmation', 'pushing needs your confirmation');
    return this.#writes.run(repo, async () => {
      const r = await this.#known(repo, true);
      if (!r.branch) return { repo, ok: false, message: 'HEAD is detached: there is no branch to push' };
      const res = await this.#git(repo, pushArgs(r.branch, r), NETWORK_MS);
      return { repo, ok: res.code === 0, message: res.code === 0 ? `pushed ${r.branch}` : `the push was refused: ${why(res)}` };
    });
  }

  async #hasRef(repo: string, ref: string): Promise<boolean> {
    return (await this.#git(repo, ['show-ref', '--verify', '--quiet', ref])).code === 0;
  }

  async #each(fn: (r: Repo) => Promise<RepoOutcome>): Promise<RepoOutcome[]> {
    const repos = this.#last.size ? [...this.#last.values()] : await this.list();
    return Promise.all(repos.filter((r) => !r.error).map((r) => this.#reads(() => this.#writes.run(r.name, () => fn(r)))));
  }

  fetchAll(): Promise<RepoOutcome[]> {
    return this.#each(async (r) => {
      const res = await this.#git(r.name, ['fetch', '--all', '--prune', '--quiet'], NETWORK_MS);
      return { repo: r.name, ok: res.code === 0, message: res.code === 0 ? 'fetched' : why(res) };
    });
  }

  /** The current branch, fast-forwarded to its upstream; a change git would have to merge or overwrite stops it. */
  async updateRepo(repo: string): Promise<RepoOutcome> {
    return this.#writes.run(repo, async () => this.#pull(await this.#known(repo, true)));
  }

  async #pull(r: Repo): Promise<RepoOutcome> {
    if (!r.branch) return { repo: r.name, ok: false, message: 'HEAD is detached: check out a branch first' };
    if (!r.upstream) return { repo: r.name, ok: false, message: `${r.branch} has no upstream` };
    if (r.gone) return { repo: r.name, ok: false, message: `${r.upstream} was deleted on the remote` };
    const res = await this.#git(r.name, ['pull', '--ff-only', '--quiet'], NETWORK_MS);
    return { repo: r.name, ok: res.code === 0, message: res.code === 0 ? `${r.branch} is up to date` : why(res) };
  }

  /** Every repository's default branch, fast-forwarded to origin's: pulled when checked out, fetched into otherwise. */
  updateMain(): Promise<RepoOutcome[]> {
    return this.#each(async (r) => {
      const base = r.defaultBranch;
      if (!base) return { repo: r.name, ok: false, message: 'no default branch known' };
      if (r.branch === base) return this.#pull(r);
      // A refspec with a destination is fast-forward only: a local main with commits of its own is left as it is.
      const res = await this.#git(r.name, ['fetch', '--quiet', 'origin', `${base}:${base}`], NETWORK_MS);
      return { repo: r.name, ok: res.code === 0, message: res.code === 0 ? `${base} is up to date` : why(res) };
    });
  }

  async cleanCandidates(): Promise<CleanCandidate[]> {
    const repos = (this.#last.size ? [...this.#last.values()] : await this.list()).filter((r) => !r.error && r.defaultBranch);
    const lists = await Promise.all(repos.map((r) => this.#reads(async () => ({ r, branches: await this.branches(r.name).catch(() => []) }))));
    const found = lists.flatMap(({ r, branches }) =>
      branches.filter((b) => !b.current && b.name !== r.defaultBranch && (b.merged || b.gone)).map((b): CleanCandidate & { base: string } => ({ repo: r.name, branch: b.name, why: b.merged ? 'merged' : 'gone', unique: 0, base: r.defaultBranch! }))
    );
    // Only a gone branch can hold work of its own; gone ones are few, each counted in parallel (bounded).
    return Promise.all(found.map(({ base, ...c }) => (c.why === 'merged' ? c : this.#reads(async () => ({ ...c, unique: await this.#unique(c.repo, base, c.branch) })))));
  }

  /** The branch's commits whose change is not in the default branch: a rebase-merged commit is not counted. */
  async #unique(repo: string, base: string, branch: string): Promise<number | null> {
    const upstream = (await this.#hasRef(repo, `refs/remotes/origin/${base}`)) ? `refs/remotes/origin/${base}` : `refs/heads/${base}`;
    const r = await this.#git(repo, ['cherry', upstream, `refs/heads/${branch}`]);
    return r.code === 0 ? r.stdout.split('\n').filter((l) => l.startsWith('+ ')).length : null;
  }

  /** Deletes the branches the page confirmed; one now current, no longer a candidate, or changed since it was shown, is left. */
  async cleanBranches(items: readonly CleanCandidate[], confirmed: boolean): Promise<RepoOutcome[]> {
    if (!confirmed) throw new ApiError('needs_confirmation', 'deleting branches needs your confirmation');
    const now = await this.cleanCandidates();
    const still = (c: CleanCandidate): CleanCandidate | undefined => now.find((n) => n.repo === c.repo && n.branch === c.branch);
    return Promise.all(
      items.map((c) =>
        this.#writes.run(c.repo, async (): Promise<RepoOutcome> => {
          const cur = still(c);
          if (!cur) return { repo: c.repo, ok: false, message: `${c.branch}: no longer merged or gone, left as it is` };
          // A branch shown as merged that is gone now, or with more commits of its own: `-D` would lose what was not shown.
          if (cur.why !== c.why || cur.unique !== c.unique) return { repo: c.repo, ok: false, message: `${c.branch}: changed since it was shown (now ${cur.why}), left as it is: look again` };
          const res = await this.#git(c.repo, ['branch', cur.why === 'merged' ? '-d' : '-D', '--', c.branch]);
          return { repo: c.repo, ok: res.code === 0, message: res.code === 0 ? `deleted ${c.branch}` : `${c.branch}: ${why(res)}` };
        })
      )
    );
  }

  async checkout(repo: string, branch: string): Promise<RepoOutcome> {
    await this.#known(repo);
    if (!(await this.#hasRef(repo, `refs/heads/${branch}`))) throw new ApiError('no_branch', `${repo} has no branch ${branch}`);
    return this.#writes.run(repo, async () => {
      const res = await this.#git(repo, ['switch', '--quiet', branch]);
      return { repo, ok: res.code === 0, message: res.code === 0 ? `on ${branch}` : why(res) };
    });
  }

  /** `-d`; a branch with commits in no other branch says so (`unmerged`), and goes only with `force`. */
  async deleteBranch({ repo, branch, force, confirmed }: { repo: string; branch: string; force: boolean; confirmed: boolean }): Promise<RepoOutcome & { unmerged?: boolean }> {
    if (!confirmed) throw new ApiError('needs_confirmation', 'deleting a branch needs your confirmation');
    const r = await this.#known(repo, true);
    if (r.branch === branch) throw new ApiError('current_branch', `${branch} is checked out in ${repo}: switch to another branch first`);
    if (!(await this.#hasRef(repo, `refs/heads/${branch}`))) throw new ApiError('no_branch', `${repo} has no branch ${branch}`);
    return this.#writes.run(repo, async () => {
      const res = await this.#git(repo, ['branch', force ? '-D' : '-d', '--', branch]);
      if (res.code === 0) return { repo, ok: true, message: `deleted ${branch}` };
      const unmerged = /not fully merged/.test(res.stderr);
      return { repo, ok: false, message: unmerged ? `${branch} has commits that are in no other branch` : why(res), ...(unmerged && { unmerged }) };
    });
  }

  /** The checkout of a GitHub repository, by owner and name; null: none under the root. */
  localOf(owner: string, name: string): string | null {
    for (const r of this.#last.values()) if (r.remote && r.remote.host === 'github.com' && r.remote.owner.toLowerCase() === owner.toLowerCase() && r.remote.name.toLowerCase() === name.toLowerCase()) return r.name;
    return null;
  }

  /** Owners of the repositories under the root on github.com: where Pull requests searches. */
  githubOwners(): string[] {
    return [...new Set([...this.#last.values()].flatMap((r) => (r.remote && r.remote.host === 'github.com' ? [r.remote.owner] : [])))].sort();
  }

  async ensureRead(): Promise<void> {
    if (!this.#last.size) await this.list();
  }
}
