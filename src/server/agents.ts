// Agents on pull requests: a review, a fix of failed checks, a resolved merge conflict. With Claudestrator a review
// (and a fix, when its githor scenario is there) is a task of its engine; otherwise githor runs Claude Code itself, in
// a worktree of its own (outside the repository: Claude Code writes nothing under `.git`), commits what it changed and
// pushes only when the page confirms.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FIX_CHECKS_SCENARIO } from '../shared/agents.js';
import type { AgentKind, AgentOptions, PrRef, Run, RunState, Scenario } from '../shared/api.js';
import type { Checkouts } from './checkouts.js';
import { checkOptions, claudeArgs, EDIT_TOOLS, READ_TOOLS, readable } from './claude.js';
import type { Claudestrator } from './claudestrator.js';
import { ApiError } from './errors.js';
import { why, type RunOptions, type RunResult, type Runner, type Spawner } from './exec.js';
import { checkRef, type GitHub, type PrDetails } from './github.js';
import { conflictPrompt, fixChecksPrompt, rebasePrompt, reviewPrompt } from './prompts.js';
import { clip } from './writer.js';

/** How much of a run's log is kept: its end. */
const LOG_KEEP = 1024 * 1024;
/** Finished runs kept for the page; older ones are forgotten, their logs with them. */
const KEEP_FINISHED = 50;
/** How long Claude Code may work on one step before it is stopped. */
const AGENT_MS = 60 * 60_000;
const NETWORK_MS = 120_000;
/** What a review is given of the diff: a big pull request whole, not every line of a generated file. */
const REVIEW_DIFF_KEEP = 200_000;

/** Where a run works: a worktree of a checkout, or a plain empty folder (a review with no checkout). */
type Workdir = { kind: 'worktree'; repo: string; repoDir: string; dir: string } | { kind: 'folder'; dir: string };

interface Entry {
  run: Run;
  log: string;
  /** Characters dropped from the log's start: offsets the page holds stay valid. */
  dropped: number;
  /** Stops the program the run runs now, and every step after it. */
  abort: AbortController;
  /** The run's work (or its push): settled once nothing of it runs any more. */
  task: Promise<void>;
  /** Its end: the work settled and its folder removed. */
  finished: Promise<void> | null;
  workdir: Workdir | null;
  /** The branch a push goes to. */
  head: string;
  /** For a forced push: what the branch on origin must still be. */
  lease: string | null;
}

export interface AgentsDeps {
  runner: Runner;
  spawner: Spawner;
  checkouts: Pick<Checkouts, 'root' | 'localOf' | 'repo' | 'path' | 'write'>;
  github: Pick<GitHub, 'view' | 'failedLogs' | 'forWriting'>;
  claudestrator: Pick<Claudestrator, 'scenarios' | 'start' | 'tasks' | 'stop'> | null;
  /** The `claude` command. */
  claude: string;
  /**
   * Where the worktrees go, each process's in a folder of its own (`<pid>`): outside the repository, since Claude Code
   * will not write under a `.git` folder. Default: `githor-worktrees` in the system's temporary folder.
   */
  worktrees?: string;
  /** How long Claude Code may work on one step; default an hour. */
  agentTimeoutMs?: number;
  now?: () => Date;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A folder only this user may enter: made so, or refused when it is a link or someone else's. */
export async function privateDir({ dir, uid = process.getuid?.() }: { dir: string; uid?: number | undefined }): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await fs.promises.lstat(dir);
  if (!s.isDirectory()) throw new ApiError('unsafe_worktrees', `${dir} is not a folder: githor puts no worktree there`);
  if (uid === undefined) return;
  if (s.uid !== uid) throw new ApiError('unsafe_worktrees', `${dir} belongs to another user: githor puts no worktree there`);
  if (s.mode & 0o077) await fs.promises.chmod(dir, 0o700);
}

/** A process that still runs (EPERM: it does, as another user's). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class Agents {
  readonly #d: AgentsDeps;
  readonly #now: () => Date;
  readonly #runs = new Map<string, Entry>();
  #polled = 0;
  #home: Promise<string> | null = null;

  constructor(deps: AgentsDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => new Date());
  }

  get #base(): string {
    return this.#d.worktrees ?? path.join(os.tmpdir(), 'githor-worktrees');
  }

  /** This process's folder of worktrees, in a base folder closed to other users. */
  #folderOfRuns(): Promise<string> {
    this.#home ??= (async () => {
      await privateDir({ dir: this.#base });
      const mine = path.join(this.#base, String(process.pid));
      await fs.promises.mkdir(mine, { recursive: true, mode: 0o700 });
      return mine;
    })().catch((err: unknown) => {
      this.#home = null;
      throw err;
    });
    return this.#home;
  }

  /**
   * Removes the worktrees of githor processes that are gone (a crash, a kill): their folders; git forgets them at the
   * next prune of their repository. Those of a githor that still runs (another window, Claudestrator's) are left.
   */
  async sweep(): Promise<void> {
    const entries = await fs.promises.readdir(this.#base, { withFileTypes: true }).catch(() => []);
    if (!entries.length) return;
    await privateDir({ dir: this.#base });
    const dead = entries.filter((d) => d.isDirectory() && /^\d+$/.test(d.name) && Number(d.name) !== process.pid && !alive(Number(d.name)));
    await Promise.all(dead.map((d) => fs.promises.rm(path.join(this.#base, d.name), { recursive: true, force: true })));
  }

  /** The unfinished Claudestrator tasks that work in a repository, by their branch. An unreachable one has none. */
  async tasksIn(repo: string): Promise<Map<string, { id: string; title: string }>> {
    const tasks = await this.#d.claudestrator?.tasks().catch(() => null);
    return new Map([...(tasks ?? [])].flatMap(([id, t]) => (t.branch && t.state !== 'done' && t.repos.includes(repo) ? [[t.branch, { id, title: t.title }] as const] : [])));
  }

  async scenarios(): Promise<Scenario[]> {
    return this.#d.claudestrator ? this.#d.claudestrator.scenarios() : [];
  }

  async start({ pr, kind, scenario, options }: { pr: PrRef; kind: AgentKind; scenario: string | null; options: AgentOptions }): Promise<Run> {
    checkRef(pr);
    checkOptions(options);
    const details = await this.#d.github.view(pr);
    const cs = this.#d.claudestrator;
    const viaEngine = cs && scenario && (kind === 'review' || (kind === 'fix-checks' && scenario === FIX_CHECKS_SCENARIO));
    if (viaEngine) return this.#startTask({ pr, kind, details, scenario });
    if (kind !== 'review' && details.fork) throw new ApiError('fork', `#${pr.number}'s branch is in another repository: githor cannot push to it`);
    const local = this.#d.checkouts.localOf(pr.owner, pr.repo);
    if (kind !== 'review' && !local) throw new ApiError('no_checkout', `no checkout of ${pr.owner}/${pr.repo} under ${this.#d.checkouts.root}: clone it there first`);
    const e = this.#entry({ kind, engine: 'claude', head: details.head, pr: { ...pr, title: details.title, url: details.url } });
    this.#launch(e, () => (kind === 'review' ? this.#review(e, { local, pr, details, options }) : this.#direct(e, { repo: local!, pr, details, options })));
    return e.run;
  }

  #entry({ kind, engine, head, pr, branch }: { kind: AgentKind; engine: Run['engine']; head: string } & Pick<Run, 'pr' | 'branch'>): Entry {
    const run: Run = { id: randomUUID().slice(0, 8), kind, engine, ...(pr && { pr }), ...(branch && { branch }), state: 'running', status: 'starting', startedAt: this.#now().toISOString() };
    const e: Entry = { run, log: '', dropped: 0, abort: new AbortController(), task: Promise.resolve(), finished: null, workdir: null, head, lease: null };
    this.#runs.set(run.id, e);
    return e;
  }

  /** Runs the work on its own; a failure ends the run with its reason (a stopped run stays stopped). */
  #launch(e: Entry, work: () => Promise<void>): void {
    e.task = Promise.resolve()
      .then(work)
      .catch((err: unknown) => this.#end(e, 'failed', message(err)));
  }

  async #startTask({ pr, kind, details, scenario }: { pr: PrRef; kind: AgentKind; details: PrDetails; scenario: string }): Promise<Run> {
    const started = await this.#d.claudestrator!.start({ url: details.url, scenario });
    const e = this.#entry({ kind, engine: 'claudestrator', head: details.head, pr: { ...pr, title: details.title, url: details.url } });
    e.run.taskId = started.taskId;
    if (started.skipped) this.#end(e, 'done', started.skipped === 'reviewed' ? 'this commit was reviewed already' : 'already under review');
    else e.run.status = `${started.created ? 'started' : 'goes on'} in Claudestrator (${scenario})`;
    return e.run;
  }

  #say(e: Entry, line: string): void {
    e.log += `${line}\n`;
    if (e.log.length > LOG_KEEP) {
      const cut = e.log.length - LOG_KEEP;
      e.log = e.log.slice(cut);
      e.dropped += cut;
    }
  }

  #end(e: Entry, state: RunState, status: string): void {
    if (e.run.state !== 'running' && e.run.state !== 'awaiting-push') return;
    e.run.state = state;
    e.run.status = status;
    if (state === 'awaiting-push') return this.#say(e, `· ${status}`);
    e.run.endedAt = this.#now().toISOString();
    this.#say(e, state === 'failed' ? `✗ ${status}` : `· ${status}`);
    void this.#finish(e);
    this.#forgetOld();
  }

  /** The folder is removed once the work has settled: never under a program that is still ending. */
  #finish(e: Entry): Promise<void> {
    e.finished ??= (async () => {
      await e.task;
      await this.#cleanup(e);
    })();
    return e.finished;
  }

  #forgetOld(): void {
    const ended = [...this.#runs.values()].filter((x) => x.run.state === 'done' || x.run.state === 'failed' || x.run.state === 'stopped');
    for (const x of ended.slice(0, Math.max(ended.length - KEEP_FINISHED, 0))) this.#runs.delete(x.run.id);
  }

  /** A program of the run: not started once the run is stopped, and ended when it is. */
  async #run(e: Entry, cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
    e.abort.signal.throwIfAborted();
    const r = await this.#d.runner.run(cmd, args, { ...opts, signal: e.abort.signal });
    e.abort.signal.throwIfAborted();
    return r;
  }

  async #git(e: Entry, cwd: string, args: readonly string[], more: Omit<RunOptions, 'cwd' | 'signal'> = {}): Promise<string> {
    const r = await this.#run(e, 'git', args, { cwd, timeoutMs: NETWORK_MS, ...more });
    if (r.code !== 0) throw new ApiError('git_failed', `git ${args[0] ?? ''}: ${why(r)}`);
    return r.stdout;
  }

  async #review(e: Entry, { local, pr, details, options }: { local: string | null; pr: PrRef; details: PrDetails; options: AgentOptions }): Promise<void> {
    e.run.status = 'reading the pull request';
    const text = await this.#d.github.forWriting(pr);
    e.abort.signal.throwIfAborted();
    // Never the user's working tree: the pull request's head in a worktree, or, with no checkout, no files at all.
    const dir = local ? await this.#worktree(e, { repo: local, fetch: [`refs/pull/${pr.number}/head`], at: 'FETCH_HEAD' }) : await this.#emptyFolder(e);
    const prompt = reviewPrompt({ url: details.url, head: details.head, base: details.base, title: text.title, body: text.body, commits: text.commits, diff: clip(text.diff, REVIEW_DIFF_KEEP), code: Boolean(local) });
    await this.#claude(e, { cwd: dir, prompt, options, tools: local ? READ_TOOLS : [] });
    this.#end(e, 'done', 'reviewed: the report is in the log');
  }

  async #direct(e: Entry, { repo, pr, details, options }: { repo: string; pr: PrRef; details: PrDetails; options: AgentOptions }): Promise<void> {
    const remote = (b: string): string => `+refs/heads/${b}:refs/remotes/origin/${b}`;
    const dir = await this.#worktree(e, { repo, fetch: [remote(details.head), remote(details.base)], at: `refs/remotes/origin/${details.head}` });
    if (e.run.kind === 'fix-checks') {
      e.run.status = 'reading the failed checks';
      const logs = await this.#d.github.failedLogs(pr);
      await this.#claude(e, { cwd: dir, prompt: fixChecksPrompt({ url: details.url, logs }), options, tools: EDIT_TOOLS });
      if (!(await this.#git(e, dir, ['status', '--porcelain'])).trim()) return this.#end(e, 'done', 'nothing changed: Claude Code found nothing to fix');
      await this.#git(e, dir, ['add', '-A']);
      await this.#git(e, dir, ['commit', '--quiet', '-m', `fix: make the failing checks of #${pr.number} pass`]);
      return this.#awaitPush(e, dir);
    }
    e.run.status = `merging ${details.base}`;
    const merge = await this.#run(e, 'git', ['merge', '--no-edit', '--quiet', `refs/remotes/origin/${details.base}`], { cwd: dir, timeoutMs: NETWORK_MS });
    const conflicted = (await this.#git(e, dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
    if (merge.code === 0) return this.#awaitPush(e, dir, `${details.base} merged in without conflicts`);
    if (!conflicted.length) return this.#end(e, 'failed', `git merge: ${why(merge)}`);
    this.#say(e, `conflicts in: ${conflicted.join(', ')}`);
    const [ours, theirs] = await Promise.all([this.#history(e, dir, 'MERGE_HEAD..HEAD', conflicted), this.#history(e, dir, 'HEAD..MERGE_HEAD', conflicted)]);
    await this.#claude(e, { cwd: dir, prompt: conflictPrompt({ url: details.url, base: details.base, files: conflicted, history: { ours, theirs } }), options, tools: EDIT_TOOLS });
    await this.#noMarkers(e, dir, conflicted);
    await this.#git(e, dir, ['add', '--', ...conflicted]);
    await this.#git(e, dir, ['commit', '--quiet', '--no-edit']);
    return this.#awaitPush(e, dir);
  }

  /** The recent commits of a range that touch these files: what an agent resolving their conflicts reads of git. */
  async #history(e: Entry, dir: string, range: string, files: readonly string[]): Promise<string> {
    const r = await this.#run(e, 'git', ['log', '-n', '20', '--format=%h %s', range, '--', ...files], { cwd: dir });
    return r.code === 0 ? r.stdout.trim() : '';
  }

  async #noMarkers(e: Entry, dir: string, files: readonly string[]): Promise<void> {
    const markers = await this.#run(e, 'git', ['grep', '-n', '-I', '-e', '^<<<<<<< ', '-e', '^>>>>>>> ', '-e', '^=======$', '--', ...files], { cwd: dir });
    if (markers.code === 0) throw new ApiError('markers_left', `conflict markers are left: ${markers.stdout.split('\n')[0] ?? ''}`);
  }

  /**
   * Rebases a local branch onto its repository's default branch (origin's), in a worktree of its own: conflicts are
   * resolved by Claude Code commit by commit. The branch then points at the result (as `git rebase` would leave it);
   * one on origin is replaced only when the page confirms the push.
   */
  async rebase({ repo, branch, options }: { repo: string; branch: string; options: AgentOptions }): Promise<Run> {
    checkOptions(options);
    const r = await this.#d.checkouts.repo(repo);
    const onto = r.defaultBranch;
    if (!onto) throw new ApiError('no_base', `${repo} has no default branch to rebase onto`);
    if (branch === onto) throw new ApiError('same_branch', `${branch} is the default branch itself`);
    const dirty = r.changes.staged + r.changes.modified + r.changes.conflicted;
    if (r.branch === branch && dirty) throw new ApiError('dirty', `${branch} is checked out in ${repo} with uncommitted changes: commit or stash them first`);
    const cwd = this.#d.checkouts.path(repo);
    if ((await this.#d.runner.run('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd })).code !== 0) throw new ApiError('no_branch', `${repo} has no branch ${branch}`);
    const e = this.#entry({ kind: 'rebase', engine: 'claude', head: branch, branch: { repo, name: branch, onto } });
    this.#launch(e, () => this.#rebase(e, { repo, cwd, branch, onto, options }));
    return e.run;
  }

  async #rebase(e: Entry, { repo, cwd, branch, onto, options }: { repo: string; cwd: string; branch: string; onto: string; options: AgentOptions }): Promise<void> {
    e.run.status = 'fetching';
    // One after the other: the branch may not be on origin, and its fetch alone fails then.
    const fetched = await this.#d.checkouts.write(repo, async () => {
      const fetch = (b: string) => this.#run(e, 'git', ['fetch', '--quiet', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`], { cwd, timeoutMs: NETWORK_MS });
      const base = await fetch(onto);
      await fetch(branch);
      return base.code === 0;
    });
    const sha = async (ref: string): Promise<string | null> => {
      const x = await this.#run(e, 'git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd });
      return x.code === 0 ? x.stdout.trim() : null;
    };
    const within = async (a: string, b: string): Promise<boolean> => (await this.#run(e, 'git', ['merge-base', '--is-ancestor', a, b], { cwd })).code === 0;
    const ontoRef = fetched ? `refs/remotes/origin/${onto}` : `refs/heads/${onto}`;
    const ontoName = fetched ? `origin/${onto}` : onto;
    const [old, remote] = await Promise.all([sha(`refs/heads/${branch}`), sha(`refs/remotes/origin/${branch}`)]);
    if (!old) return this.#end(e, 'failed', `${branch} is gone`);
    const elsewhere = await this.#checkedOutElsewhere(e, cwd, branch);
    if (elsewhere) return this.#end(e, 'failed', `${branch} is checked out in another worktree (${elsewhere}): rebase it there`);

    // The forced push replaces origin's branch: every commit on it must be in what is rebased, or it would be lost.
    let start = old;
    if (remote && !(await within(remote, old))) {
      if (!(await within(old, remote))) {
        const n = (await this.#git(e, cwd, ['rev-list', '--count', `${old}..${remote}`])).trim();
        return this.#end(e, 'failed', `origin's ${branch} has ${n} commit(s) that yours has not: pull them into ${branch} first, then rebase`);
      }
      start = remote;
      this.#say(e, `${branch} is behind origin's: origin's ${remote.slice(0, 7)} is rebased`);
    }
    if (await within(ontoRef, start)) return this.#end(e, 'done', start === old ? `${branch} is on top of ${ontoName} already` : `origin's ${branch} is on top of ${ontoName} already: pull it into ${branch}`);

    const dir = await this.#worktree(e, { repo, fetch: [], at: start });
    // No editor ever opens: a continued commit keeps its message.
    const git = (args: readonly string[]) => this.#run(e, 'git', args, { cwd: dir, timeoutMs: NETWORK_MS, env: { GIT_EDITOR: 'true' } });

    e.run.status = `rebasing onto ${onto}`;
    let step = await git(['rebase', ontoRef]);
    for (let round = 0; step.code !== 0; round++) {
      if (round >= 100) return this.#end(e, 'failed', 'more than 100 stops: rebase it by hand');
      const conflicted = (await this.#git(e, dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
      if (!conflicted.length) {
        // A commit whose change is in the base already: nothing of it is left to apply.
        if ((await git(['diff', '--cached', '--quiet'])).code === 0 && /nothing to commit|--allow-empty|previous cherry-pick is now empty/i.test(`${step.stdout}${step.stderr}`)) {
          step = await git(['rebase', '--skip']);
          continue;
        }
        return this.#end(e, 'failed', `git rebase: ${why(step)}`);
      }
      const commit = (await git(['log', '-1', '--format=%s', 'REBASE_HEAD'])).stdout.trim();
      this.#say(e, `conflicts applying "${commit}": ${conflicted.join(', ')}`);
      const history = await this.#history(e, dir, 'REBASE_HEAD..HEAD', conflicted);
      await this.#claude(e, { cwd: dir, prompt: rebasePrompt({ branch, onto, commit, files: conflicted, history }), options, tools: EDIT_TOOLS });
      await this.#noMarkers(e, dir, conflicted);
      await this.#git(e, dir, ['add', '--', ...conflicted]);
      e.run.status = `rebasing onto ${onto}`;
      step = await git(['rebase', '--continue']);
    }
    const done = (await this.#git(e, dir, ['rev-parse', 'HEAD'])).trim();

    // The branch moves to the result, unless it moved on meanwhile; checked out, its working tree follows it.
    const moved = await this.#d.checkouts.write(repo, async () => {
      e.abort.signal.throwIfAborted();
      const there = await this.#checkedOutElsewhere(e, cwd, branch);
      if (there) return `${branch} was checked out in another worktree meanwhile (${there}): rebase it there`;
      const now = await this.#d.checkouts.repo(repo);
      if (now.branch === branch) {
        if ((await sha('HEAD')) !== old) return `${branch} moved on while it was rebased`;
        const k = await this.#run(e, 'git', ['reset', '--quiet', '--keep', done], { cwd });
        return k.code === 0 ? null : `could not move ${branch}: ${why(k)}`;
      }
      const u = await this.#run(e, 'git', ['update-ref', '-m', `githor: rebase onto ${onto}`, `refs/heads/${branch}`, done, old], { cwd });
      return u.code === 0 ? null : `${branch} moved on while it was rebased`;
    });
    if (moved) return this.#end(e, 'failed', moved);
    this.#say(e, `${branch}: ${old.slice(0, 7)} → ${done.slice(0, 7)}`);
    if (!remote) return this.#end(e, 'done', `rebased onto ${onto}; ${branch} is not on origin, so there is nothing to push`);
    e.lease = remote;
    e.run.force = true;
    e.run.pending = (await this.#git(e, dir, ['log', '--oneline', `${ontoRef}..HEAD`])).trim();
    this.#end(e, 'awaiting-push', `rebased onto ${onto}: confirm to replace ${branch} on origin`);
  }

  /** The worktree, other than the checkout itself, that has the branch checked out; null: none. */
  async #checkedOutElsewhere(e: Entry, cwd: string, branch: string): Promise<string | null> {
    const here = await fs.promises.realpath(cwd);
    let at: string | null = null;
    for (const line of (await this.#git(e, cwd, ['worktree', 'list', '--porcelain'])).split('\n')) {
      if (line.startsWith('worktree ')) at = line.slice(9);
      else if (line === `branch refs/heads/${branch}` && at) {
        const real = await fs.promises.realpath(at).catch(() => null);
        if (real && real !== here) return at;
      }
    }
    return null;
  }

  /**
   * A detached worktree of the checkout at `at`, after the refspecs of `fetch` are fetched: outside the repository,
   * so the user's working tree is never touched. The repository is written to in its turn.
   */
  async #worktree(e: Entry, { repo, fetch, at }: { repo: string; fetch: readonly string[]; at: string }): Promise<string> {
    e.run.status = 'fetching';
    const repoDir = this.#d.checkouts.path(repo);
    const dir = path.join(await this.#folderOfRuns(), `${path.basename(repoDir)}-${e.run.id}`);
    await this.#d.checkouts.write(repo, async () => {
      // Worktrees whose folders a crash or a sweep removed are forgotten first.
      await this.#run(e, 'git', ['worktree', 'prune'], { cwd: repoDir });
      if (fetch.length) await this.#git(e, repoDir, ['fetch', '--quiet', 'origin', ...fetch]);
      // Set before git makes it: a run stopped meanwhile still removes what was made.
      e.workdir = { kind: 'worktree', repo, repoDir, dir };
      await this.#git(e, repoDir, ['worktree', 'add', '--quiet', '--detach', dir, at]);
    });
    this.#say(e, `worktree at ${at === 'FETCH_HEAD' ? 'the pull request' : at.replace('refs/remotes/', '')}: ${dir}`);
    return dir;
  }

  async #emptyFolder(e: Entry): Promise<string> {
    const dir = path.join(await this.#folderOfRuns(), `review-${e.run.id}`);
    e.workdir = { kind: 'folder', dir };
    await fs.promises.mkdir(dir, { mode: 0o700 });
    return dir;
  }

  async #awaitPush(e: Entry, dir: string, status = 'ready to push'): Promise<void> {
    e.run.pending = (await this.#git(e, dir, ['show', '--stat', '--format=%s%n', 'HEAD'])).trim();
    this.#end(e, 'awaiting-push', `${status}: confirm to push to ${e.head}`);
  }

  async #claude(e: Entry, { cwd, prompt, options, tools }: { cwd: string; prompt: string; options: AgentOptions; tools: readonly string[] }): Promise<void> {
    e.abort.signal.throwIfAborted();
    e.run.status = `Claude Code (${options.model}, ${options.effort}) works`;
    const ms = this.#d.agentTimeoutMs ?? AGENT_MS;
    const live = this.#d.spawner.spawn(this.#d.claude, claudeArgs({ options, tools }), { cwd, input: prompt, timeoutMs: ms, signal: e.abort.signal });
    live.onLine((l) => readable(l).forEach((x) => this.#say(e, x)));
    const end = await new Promise<{ code: number; timedOut: boolean }>((resolve) => live.onExit(resolve));
    e.abort.signal.throwIfAborted();
    if (end.timedOut) throw new ApiError('agent_timeout', `Claude Code timed out after ${ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`}`);
    if (end.code !== 0) throw new ApiError('agent_failed', `Claude Code ended with ${end.code}`);
  }

  /**
   * Pushes the agent's commit to its branch: never forced, so a branch that moved on is left as it is. A rebase is
   * pushed with a lease: it replaces the branch only while origin still has what githor rebased.
   */
  async push(id: string, confirmed: boolean): Promise<Run> {
    const e = this.#get(id);
    const wd = e.workdir;
    if (e.run.state !== 'awaiting-push' || wd?.kind !== 'worktree') throw new ApiError('not_awaiting_push', 'this run has nothing to push');
    if (!confirmed) throw new ApiError('needs_confirmation', 'pushing needs your confirmation');
    e.run.state = 'running';
    e.run.status = `pushing to ${e.head}`;
    // A rebased branch replaces the one on origin, but only if nobody pushed to it since githor read it.
    const lease = e.lease ? [`--force-with-lease=refs/heads/${e.head}:${e.lease}`] : [];
    const pushing = this.#d.checkouts
      .write(wd.repo, () => this.#run(e, 'git', ['push', '--quiet', ...lease, 'origin', `HEAD:refs/heads/${e.head}`], { cwd: wd.dir, timeoutMs: NETWORK_MS }))
      .then(
        (r) => this.#end(e, r.code === 0 ? 'done' : 'failed', r.code === 0 ? `pushed to ${e.head}` : `push refused: ${why(r)} (the branch may have moved on: run it again)`),
        (err: unknown) => this.#end(e, 'failed', message(err))
      );
    e.task = pushing;
    await pushing;
    return e.run;
  }

  async stop(id: string): Promise<void> {
    const e = this.#get(id);
    if (e.run.state !== 'running' && e.run.state !== 'awaiting-push') return;
    if (e.run.engine === 'claudestrator' && e.run.taskId && e.run.state === 'running') await this.#d.claudestrator?.stop(e.run.taskId);
    e.abort.abort();
    this.#end(e, 'stopped', 'stopped');
  }

  dismiss(id: string): void {
    const e = this.#get(id);
    if (e.run.state === 'running') throw new ApiError('running', 'stop it first');
    void this.#finish(e);
    this.#runs.delete(id);
  }

  /** Stops every run of githor's own and removes its folder, for when githor ends; Claudestrator's tasks go on. */
  async shutdown(): Promise<void> {
    const all = [...this.#runs.values()];
    for (const e of all) {
      if (e.run.engine !== 'claude') continue;
      e.abort.abort();
      this.#end(e, 'stopped', 'githor ended');
    }
    await Promise.all(all.map((e) => this.#finish(e)));
  }

  async #cleanup(e: Entry): Promise<void> {
    const wd = e.workdir;
    if (!wd) return;
    e.workdir = null;
    try {
      if (wd.kind === 'folder') return await fs.promises.rm(wd.dir, { recursive: true, force: true });
      await this.#d.checkouts.write(wd.repo, async () => {
        const r = await this.#d.runner.run('git', ['worktree', 'remove', '--force', wd.dir], { cwd: wd.repoDir });
        if (r.code === 0) return;
        // Never added whole (stopped while git made it): its folder goes, and git forgets it.
        await fs.promises.rm(wd.dir, { recursive: true, force: true });
        await this.#d.runner.run('git', ['worktree', 'prune'], { cwd: wd.repoDir });
      });
    } catch (err) {
      this.#say(e, `could not remove ${wd.dir}: ${message(err)}`);
    }
  }

  #get(id: string): Entry {
    const e = this.#runs.get(id);
    if (!e) throw new ApiError('no_run', `no run ${id}`);
    return e;
  }

  /** Every run, newest first; Claudestrator's tasks asked for their state at most every few seconds. */
  async list(): Promise<Run[]> {
    const cs = this.#d.claudestrator;
    const open = [...this.#runs.values()].filter((e) => e.run.engine === 'claudestrator' && e.run.state === 'running' && e.run.taskId);
    if (cs && open.length && Date.now() - this.#polled > 3000) {
      this.#polled = Date.now();
      const tasks = await cs.tasks().catch(() => null);
      for (const e of open) {
        const t = tasks?.get(e.run.taskId!);
        if (!t) continue;
        if (t.state === 'done' || t.state === 'failed' || t.state === 'stopped') this.#end(e, t.state, t.status || t.state);
        else e.run.status = t.state === 'waiting' ? `waits for your answer in Claudestrator: ${t.status}` : t.status || 'runs in Claudestrator';
      }
    }
    return [...this.#runs.values()].map((e) => e.run).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  log(id: string, from: number): { text: string; next: number } {
    const e = this.#get(id);
    const start = Math.max(from - e.dropped, 0);
    return { text: e.log.slice(start), next: e.dropped + e.log.length };
  }
}
