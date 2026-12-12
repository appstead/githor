// Agents on pull requests: a review, a fix of failed checks, a resolved merge conflict. With Claudestrator a review
// (and a fix, when its githor scenario is there) is a task of its engine; otherwise githor runs Claude Code itself, in
// a worktree of its own (outside the repository: Claude Code writes nothing under `.git`), commits what it changed and
// pushes only when the page confirms.
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import type { AgentKind, AgentOptions, PrRef, Run, RunState, Scenario } from '../shared/api.js';
import { ApiError, type Checkouts } from './checkouts.js';
import { checkOptions, claudeArgs, EDIT_TOOLS, READ_TOOLS, readable, type Live, type Spawner } from './claude.js';
import type { Claudestrator } from './claudestrator.js';
import { why, type Runner } from './exec.js';
import { checkRef, type GitHub, type PrDetails } from './github.js';
import { conflictPrompt, fixChecksPrompt, rebasePrompt, reviewPrompt } from './prompts.js';

/** The scenario githor's own library brings for failed checks; used when Claudestrator lists it. */
export const FIX_CHECKS_SCENARIO = 'githor-fix-checks';
/** How much of a run's log is kept: its end. */
const LOG_KEEP = 1024 * 1024;

interface Worktree {
  /** The checkout it belongs to, and the worktree's folder. */
  repoDir: string;
  dir: string;
}

interface Entry {
  run: Run;
  log: string;
  /** Characters dropped from the log's start: offsets the page holds stay valid. */
  dropped: number;
  live: Live | null;
  worktree: Worktree | null;
  /** The branch a push goes to. */
  head: string;
  /** For a forced push: what the branch on origin must still be. */
  lease: string | null;
}

export interface AgentsDeps {
  runner: Runner;
  spawner: Spawner;
  checkouts: Pick<Checkouts, 'root' | 'localOf' | 'repo' | 'path' | 'write'>;
  github: Pick<GitHub, 'view' | 'failedLogs'>;
  claudestrator: Pick<Claudestrator, 'scenarios' | 'start' | 'tasks' | 'stop'> | null;
  /** The `claude` command. */
  claude: string;
  /**
   * Where the worktrees go: outside the repository, since Claude Code will not write under a `.git` folder. Default:
   * `githor-worktrees` in the system's temporary folder (the user's own on macOS).
   */
  worktrees?: string;
  now?: () => Date;
}

export class Agents {
  readonly #d: AgentsDeps;
  readonly #now: () => Date;
  readonly #runs = new Map<string, Entry>();
  #polled = 0;

  constructor(deps: AgentsDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => new Date());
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
    const cwd = local ? path.join(this.#d.checkouts.root, local) : this.#d.checkouts.root;
    void this.#direct(e, { cwd, pr, details, options }).catch((err: unknown) => this.#end(e, 'failed', err instanceof Error ? err.message : String(err)));
    return e.run;
  }

  #entry({ kind, engine, head, pr, branch }: { kind: AgentKind; engine: Run['engine']; head: string } & Pick<Run, 'pr' | 'branch'>): Entry {
    const run: Run = { id: randomUUID().slice(0, 8), kind, engine, ...(pr && { pr }), ...(branch && { branch }), state: 'running', status: 'starting', startedAt: this.#now().toISOString() };
    const e: Entry = { run, log: '', dropped: 0, live: null, worktree: null, head, lease: null };
    this.#runs.set(run.id, e);
    return e;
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
    if (state !== 'awaiting-push') e.run.endedAt = this.#now().toISOString();
    this.#say(e, state === 'failed' ? `✗ ${status}` : `· ${status}`);
    if (state !== 'awaiting-push') void this.#cleanup(e);
  }

  async #git(cwd: string, args: readonly string[], timeoutMs = 120_000): Promise<string> {
    const r = await this.#d.runner.run('git', args, { cwd, timeoutMs });
    if (r.code !== 0) throw new ApiError('git_failed', `git ${args[0] ?? ''}: ${why(r)}`);
    return r.stdout;
  }

  async #direct(e: Entry, { cwd, pr, details, options }: { cwd: string; pr: PrRef; details: PrDetails; options: AgentOptions }): Promise<void> {
    const { kind } = e.run;
    if (kind === 'review') {
      const code = await this.#claude(e, { cwd, prompt: reviewPrompt(details), options, tools: READ_TOOLS });
      return this.#end(e, code === 0 ? 'done' : 'failed', code === 0 ? 'reviewed: the report is in the log' : `Claude Code ended with ${code}`);
    }
    const wt = await this.#worktree(e, { repoDir: cwd, details });
    if (kind === 'fix-checks') {
      e.run.status = 'reading the failed checks';
      const logs = await this.#d.github.failedLogs(pr);
      const code = await this.#claude(e, { cwd: wt.dir, prompt: fixChecksPrompt({ url: details.url, logs }), options, tools: EDIT_TOOLS });
      if (code !== 0) return this.#end(e, 'failed', `Claude Code ended with ${code}`);
      if (!(await this.#git(wt.dir, ['status', '--porcelain'])).trim()) return this.#end(e, 'done', 'nothing changed: Claude Code found nothing to fix');
      await this.#git(wt.dir, ['add', '-A']);
      await this.#git(wt.dir, ['commit', '--quiet', '-m', `fix: make the failing checks of #${pr.number} pass`]);
      return this.#awaitPush(e, wt);
    }
    e.run.status = `merging ${details.base}`;
    const merge = await this.#d.runner.run('git', ['merge', '--no-edit', '--quiet', `refs/remotes/origin/${details.base}`], { cwd: wt.dir, timeoutMs: 120_000 });
    const conflicted = (await this.#git(wt.dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
    if (merge.code === 0) return this.#awaitPush(e, wt, `${details.base} merged in without conflicts`);
    if (!conflicted.length) return this.#end(e, 'failed', `git merge: ${why(merge)}`);
    this.#say(e, `conflicts in: ${conflicted.join(', ')}`);
    const code = await this.#claude(e, { cwd: wt.dir, prompt: conflictPrompt({ url: details.url, base: details.base, files: conflicted }), options, tools: EDIT_TOOLS });
    if (code !== 0) return this.#end(e, 'failed', `Claude Code ended with ${code}`);
    const markers = await this.#d.runner.run('git', ['grep', '-n', '-I', '-e', '^<<<<<<< ', '-e', '^>>>>>>> ', '-e', '^=======$', '--', ...conflicted], { cwd: wt.dir });
    if (markers.code === 0) return this.#end(e, 'failed', `conflict markers are left: ${markers.stdout.split('\n')[0] ?? ''}`);
    await this.#git(wt.dir, ['add', '--', ...conflicted]);
    await this.#git(wt.dir, ['commit', '--quiet', '--no-edit']);
    return this.#awaitPush(e, wt);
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
    void this.#rebase(e, { repo, cwd, branch, onto, options }).catch((err: unknown) => this.#end(e, 'failed', err instanceof Error ? err.message : String(err)));
    return e.run;
  }

  async #rebase(e: Entry, { repo, cwd, branch, onto, options }: { repo: string; cwd: string; branch: string; onto: string; options: AgentOptions }): Promise<void> {
    e.run.status = 'fetching';
    const fetch = (b: string) => this.#d.runner.run('git', ['fetch', '--quiet', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`], { cwd, timeoutMs: 120_000 });
    // The branch may not be on origin: its fetch alone fails.
    const [base] = await Promise.all([fetch(onto), fetch(branch)]);
    const sha = async (ref: string): Promise<string | null> => {
      const x = await this.#d.runner.run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd });
      return x.code === 0 ? x.stdout.trim() : null;
    };
    const ontoRef = base.code === 0 ? `refs/remotes/origin/${onto}` : `refs/heads/${onto}`;
    const [old, remote] = await Promise.all([sha(`refs/heads/${branch}`), sha(`refs/remotes/origin/${branch}`)]);
    if (!old) return this.#end(e, 'failed', `${branch} is gone`);
    if ((await this.#d.runner.run('git', ['merge-base', '--is-ancestor', ontoRef, old], { cwd })).code === 0) return this.#end(e, 'done', `${branch} is on top of ${ontoRef.replace('refs/remotes/', '').replace('refs/heads/', '')} already`);

    const dir = await this.#worktreeDir(cwd, e.run.id);
    await this.#git(cwd, ['worktree', 'add', '--quiet', '--detach', dir, old]);
    const wt: Worktree = { repoDir: cwd, dir };
    e.worktree = wt;
    this.#say(e, `worktree at ${branch} (${old.slice(0, 7)}): ${dir}`);
    // No editor ever opens: a continued commit keeps its message.
    const git = (args: readonly string[]) => this.#d.runner.run('git', args, { cwd: dir, timeoutMs: 120_000, env: { GIT_EDITOR: 'true' } });
    const abort = async (why: string): Promise<void> => {
      await git(['rebase', '--abort']);
      this.#end(e, 'failed', why);
    };

    e.run.status = `rebasing onto ${onto}`;
    let step = await git(['rebase', ontoRef]);
    for (let round = 0; step.code !== 0; round++) {
      if (round >= 100) return abort('more than 100 stops: rebase it by hand');
      const conflicted = (await this.#git(dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
      if (!conflicted.length) {
        // A commit whose change is in the base already: nothing of it is left to apply.
        if ((await git(['diff', '--cached', '--quiet'])).code === 0 && /nothing to commit|--allow-empty|previous cherry-pick is now empty/i.test(`${step.stdout}${step.stderr}`)) {
          step = await git(['rebase', '--skip']);
          continue;
        }
        return abort(`git rebase: ${why(step)}`);
      }
      const commit = (await git(['log', '-1', '--format=%s', 'REBASE_HEAD'])).stdout.trim();
      this.#say(e, `conflicts applying "${commit}": ${conflicted.join(', ')}`);
      const code = await this.#claude(e, { cwd: dir, prompt: rebasePrompt({ branch, onto, commit, files: conflicted }), options, tools: EDIT_TOOLS });
      if (code !== 0) return abort(`Claude Code ended with ${code}`);
      const markers = await this.#d.runner.run('git', ['grep', '-n', '-I', '-e', '^<<<<<<< ', '-e', '^>>>>>>> ', '-e', '^=======$', '--', ...conflicted], { cwd: dir });
      if (markers.code === 0) return abort(`conflict markers are left: ${markers.stdout.split('\n')[0] ?? ''}`);
      await this.#git(dir, ['add', '--', ...conflicted]);
      e.run.status = `rebasing onto ${onto}`;
      step = await git(['rebase', '--continue']);
    }
    const done = (await this.#git(dir, ['rev-parse', 'HEAD'])).trim();

    // The branch moves to the result, unless it moved on meanwhile; checked out, its working tree follows it.
    const moved = await this.#d.checkouts.write(repo, async () => {
      const now = await this.#d.checkouts.repo(repo);
      if (now.branch === branch) {
        if ((await sha('HEAD')) !== old) return `${branch} moved on while it was rebased`;
        const k = await this.#d.runner.run('git', ['reset', '--quiet', '--keep', done], { cwd });
        return k.code === 0 ? null : `could not move ${branch}: ${why(k)}`;
      }
      const u = await this.#d.runner.run('git', ['update-ref', '-m', `githor: rebase onto ${onto}`, `refs/heads/${branch}`, done, old], { cwd });
      return u.code === 0 ? null : `${branch} moved on while it was rebased`;
    });
    if (moved) return this.#end(e, 'failed', moved);
    this.#say(e, `${branch}: ${old.slice(0, 7)} → ${done.slice(0, 7)}`);
    if (!remote) return this.#end(e, 'done', `rebased onto ${onto}; ${branch} is not on origin, so there is nothing to push`);
    e.lease = remote;
    e.run.force = true;
    e.run.pending = (await this.#git(dir, ['log', '--oneline', `${ontoRef}..HEAD`])).trim();
    this.#end(e, 'awaiting-push', `rebased onto ${onto}: confirm to replace ${branch} on origin`);
  }

  /** A folder for a run's worktree; worktrees of runs that a crash or a restart left behind are forgotten first. */
  async #worktreeDir(repoDir: string, id: string): Promise<string> {
    await this.#d.runner.run('git', ['worktree', 'prune'], { cwd: repoDir });
    return path.join(this.#d.worktrees ?? path.join(os.tmpdir(), 'githor-worktrees'), `${path.basename(repoDir)}-${id}`);
  }

  /** A worktree at the pull request's head, outside the repository: the user's working tree is never touched. */
  async #worktree(e: Entry, { repoDir, details }: { repoDir: string; details: PrDetails }): Promise<Worktree> {
    e.run.status = 'fetching';
    const dir = await this.#worktreeDir(repoDir, e.run.id);
    await this.#git(repoDir, ['fetch', '--quiet', 'origin', `+refs/heads/${details.head}:refs/remotes/origin/${details.head}`, `+refs/heads/${details.base}:refs/remotes/origin/${details.base}`]);
    await this.#git(repoDir, ['worktree', 'add', '--quiet', '--detach', dir, `refs/remotes/origin/${details.head}`]);
    e.worktree = { repoDir, dir };
    this.#say(e, `worktree at ${details.head}: ${dir}`);
    return e.worktree;
  }

  async #awaitPush(e: Entry, wt: Worktree, status = 'ready to push'): Promise<void> {
    e.run.pending = (await this.#git(wt.dir, ['show', '--stat', '--format=%s%n', 'HEAD'])).trim();
    this.#end(e, 'awaiting-push', `${status}: confirm to push to ${e.head}`);
  }

  #claude(e: Entry, { cwd, prompt, options, tools }: { cwd: string; prompt: string; options: AgentOptions; tools: readonly string[] }): Promise<number> {
    e.run.status = `Claude Code (${options.model}, ${options.effort}) works`;
    const live = this.#d.spawner.spawn(this.#d.claude, claudeArgs({ prompt, options, tools }), { cwd });
    e.live = live;
    live.onLine((l) => readable(l).forEach((x) => this.#say(e, x)));
    return new Promise((resolve) =>
      live.onExit((code) => {
        e.live = null;
        resolve(code);
      })
    );
  }

  /**
   * Pushes the agent's commit to its branch: never forced, so a branch that moved on is left as it is. A rebase is
   * pushed with a lease: it replaces the branch only while origin still has what githor rebased.
   */
  async push(id: string, confirmed: boolean): Promise<Run> {
    const e = this.#get(id);
    if (e.run.state !== 'awaiting-push' || !e.worktree) throw new ApiError('not_awaiting_push', 'this run has nothing to push');
    if (!confirmed) throw new ApiError('needs_confirmation', 'pushing needs your confirmation');
    e.run.state = 'running';
    e.run.status = `pushing to ${e.head}`;
    // A rebased branch replaces the one on origin, but only if nobody pushed to it since githor read it.
    const lease = e.lease ? [`--force-with-lease=refs/heads/${e.head}:${e.lease}`] : [];
    const r = await this.#d.runner.run('git', ['push', '--quiet', ...lease, 'origin', `HEAD:refs/heads/${e.head}`], { cwd: e.worktree.dir, timeoutMs: 120_000 });
    this.#end(e, r.code === 0 ? 'done' : 'failed', r.code === 0 ? `pushed to ${e.head}` : `push refused: ${why(r)} (the branch may have moved on: run it again)`);
    return e.run;
  }

  async stop(id: string): Promise<void> {
    const e = this.#get(id);
    if (e.run.engine === 'claudestrator' && e.run.taskId && e.run.state === 'running') await this.#d.claudestrator?.stop(e.run.taskId);
    e.live?.kill();
    this.#end(e, 'stopped', 'stopped');
  }

  dismiss(id: string): void {
    const e = this.#get(id);
    if (e.run.state === 'running') throw new ApiError('running', 'stop it first');
    void this.#cleanup(e);
    this.#runs.delete(id);
  }

  async #cleanup(e: Entry): Promise<void> {
    const wt = e.worktree;
    if (!wt) return;
    e.worktree = null;
    const r = await this.#d.runner.run('git', ['worktree', 'remove', '--force', wt.dir], { cwd: wt.repoDir });
    if (r.code !== 0) this.#say(e, `could not remove the worktree ${wt.dir}: ${why(r)}`);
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
