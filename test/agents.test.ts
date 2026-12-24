// Agents on real throwaway repositories, with Claude Code and GitHub faked at their edges.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { Run } from '../src/shared/api.js';
import { Agents, privateDir, type AgentsDeps } from '../src/server/agents.js';
import type { TaskLine } from '../src/server/claudestrator.js';
import { Checkouts } from '../src/server/checkouts.js';
import { processRunner, type Live, type RunResult, type Runner, type Spawner } from '../src/server/exec.js';
import { git, pushCommit, tmp, world, write } from './helpers.js';

const PR = { owner: 'acme', repo: 'api', number: 1 };
const OPTIONS = { model: 'sonnet', effort: 'medium' as const };
const DETAILS = { title: 'feat: x', url: 'https://github.com/acme/api/pull/1', head: 'feat/x', base: 'main', fork: false };
const TEXT = { ...DETAILS, body: 'Adds x.', commits: '- change a.txt', diff: 'diff --git a/a.txt b/a.txt\n-one\n+feat' };

interface Call {
  args: readonly string[];
  cwd: string;
  input: string;
}

/**
 * Claude Code that does `work` in the folder it runs in, then exits with `code`; what it got is kept. Stopped, it
 * ends after `lingerMs` (a program finishing its own exit), first calling `onStopped`; out of time, it ends timed out.
 */
function fakeClaude(work: (cwd: string) => void, { code = 0, hang = false, lingerMs = 0, onStopped }: { code?: number; hang?: boolean; lingerMs?: number; onStopped?: (cwd: string) => void } = {}): Spawner & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    spawn(_cmd, args, { cwd, input = '', signal, timeoutMs }): Live {
      calls.push({ args, cwd, input });
      const lines: ((l: string) => void)[] = [];
      const exits: ((end: { code: number; timedOut: boolean }) => void)[] = [];
      let ended = false;
      const exit = (end: { code: number; timedOut: boolean }): void => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        exits.forEach((f) => f(end));
      };
      const timer = setTimeout(() => exit({ code: -1, timedOut: true }), timeoutMs);
      signal?.addEventListener('abort', () =>
        setTimeout(() => {
          onStopped?.(cwd);
          exit({ code: -1, timedOut: false });
        }, lingerMs)
      );
      if (!hang)
        setImmediate(() => {
          work(cwd);
          lines.forEach((f) => f(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Resolved a.txt.' }] } })));
          exit({ code, timedOut: false });
        });
      return { onLine: (f) => void lines.push(f), onExit: (f) => void exits.push(f) };
    },
  };
}

/** A pull request `feat/x` into `main` that conflicts in a.txt, and a checkout `api` of it under the root. */
function conflicted(): { root: string; api: string; author: string; origin: string } {
  const w = world();
  const author = w.clone('author');
  git(author, 'switch', '-q', '-c', 'feat/x');
  pushCommit({ dir: author, branch: 'feat/x', file: 'a.txt', text: 'feat\n' });
  pushCommit({ dir: author, branch: 'main', file: 'a.txt', text: 'main\n' });
  const api = w.clone('api');
  return { root: w.root, api, author, origin: w.origin };
}

function agents({ root, spawner, claudestrator = null, runner = processRunner(), checkouts = local(root), of = 'api', ...more }: { root: string; spawner: Spawner; claudestrator?: AgentsDeps['claudestrator']; runner?: Runner; checkouts?: AgentsDeps['checkouts']; of?: string | null; agentTimeoutMs?: number; worktrees?: string }): Agents {
  return new Agents({
    runner,
    spawner,
    checkouts: { ...checkouts, root, localOf: () => of },
    github: { view: async () => DETAILS, failedLogs: async () => 'test failed', forWriting: async () => TEXT },
    claudestrator,
    claude: 'claude',
    worktrees: more.worktrees ?? tmp('githor-wt-'),
    ...(more.agentTimeoutMs !== undefined && { agentTimeoutMs: more.agentTimeoutMs }),
  });
}

/** The real checkouts of the root, with `api` taken for the pull requests' repository (its origin is a folder). */
function local(root: string, of: string | null = 'api', runner: Runner = processRunner()): AgentsDeps['checkouts'] {
  const c = new Checkouts({ root, runner });
  return { root, localOf: () => of, repo: (n) => c.repo(n), path: (n) => path.join(root, n), write: (n, fn) => c.write(n, fn) };
}

async function until(a: Agents, id: string, states: Run['state'][]): Promise<Run> {
  for (let i = 0; i < 200; i++) {
    const r = (await a.list()).find((x) => x.id === id);
    if (r && states.includes(r.state)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error(`run ${id} never reached ${states.join(' or ')}`);
}

/** Waits until the run's status says it is at a step. */
async function at(a: Agents, id: string, step: RegExp): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (step.test((await a.list()).find((x) => x.id === id)?.status ?? '')) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error(`run ${id} never reached ${String(step)}`);
}

/** git, with every fetch held until the run is stopped: a slow network, and the moment to stop at. */
function heldFetch(): Runner & { reached: Promise<void> } {
  const inner = processRunner();
  let reached!: () => void;
  const p = new Promise<void>((r) => (reached = r));
  return {
    reached: p,
    run(cmd, args, opts) {
      if (args[0] !== 'fetch') return inner.run(cmd, args, opts);
      reached();
      return new Promise<RunResult>((res) => opts.signal?.addEventListener('abort', () => res({ code: -1, stdout: '', stderr: 'stopped', timedOut: false })));
    },
  };
}

const worktreesOf = (repo: string): string => git(repo, 'worktree', 'list', '--porcelain');

test('resolve conflict: merged in a worktree of its own, resolved, committed, and pushed only once confirmed', async () => {
  const { root, api, author } = conflicted();
  const claude = fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n'));
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS });
  const ready = await until(a, run.id, ['awaiting-push', 'failed']);
  assert.equal(ready.state, 'awaiting-push', ready.status);
  assert.match(ready.pending ?? '', /a\.txt/);
  assert.match(claude.calls[0]!.cwd, /githor-wt-[^/]+\/\d+\/api-[0-9a-f]{8}$/, "Claude Code works in githor's worktree, outside .git");
  assert.ok(claude.calls[0]!.args.includes('acceptEdits'));
  assert.match(claude.calls[0]!.input, /change a\.txt/, "each side's commits to the file are in its prompt");
  assert.equal(git(api, 'branch', '--show-current').trim(), 'main', "the user's checkout stays where it was");
  assert.equal(git(api, 'status', '--porcelain'), '', 'and clean');

  await assert.rejects(() => a.push(run.id, false), { code: 'needs_confirmation' });
  const pushed = await a.push(run.id, true);
  assert.equal(pushed.state, 'done', pushed.status);
  git(author, 'fetch', '-q', 'origin');
  assert.equal(git(author, 'show', 'origin/feat/x:a.txt'), 'main\nfeat\n');
  assert.equal(git(author, 'rev-list', '--count', 'origin/feat/x', '^origin/main'), '2\n', 'the merge commit sits on the PR branch');
  await a.shutdown();
  assert.equal(fs.existsSync(claude.calls[0]!.cwd), false, 'the worktree is removed');
});

test('resolve conflict: markers left behind fail the run, and nothing is committed or pushed', async () => {
  const { root, author } = conflicted();
  const a = agents({ root, spawner: fakeClaude(() => undefined) });
  const run = await a.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS });
  const end = await until(a, run.id, ['failed', 'awaiting-push']);
  assert.equal(end.state, 'failed');
  assert.match(end.status, /conflict markers are left/);
  git(author, 'fetch', '-q', 'origin');
  assert.equal(git(author, 'show', 'origin/feat/x:a.txt'), 'feat\n');
});

test('fix checks: what Claude Code changed is committed with the failed logs in its prompt; nothing changed ends the run', async () => {
  const { root } = conflicted();
  const claude = fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'fix.txt'), 'fixed\n'));
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  const ready = await until(a, run.id, ['awaiting-push', 'failed', 'done']);
  assert.equal(ready.state, 'awaiting-push', ready.status);
  assert.match(claude.calls[0]!.input, /--- begin failed checks [0-9a-f]+ ---\ntest failed\n--- end failed checks/, 'the logs, fenced as data');
  assert.ok(!claude.calls[0]!.args.some((x) => x.includes('test failed')), 'the prompt is not an argument');
  assert.match(ready.pending ?? '', /make the failing checks of #1 pass/);

  const idle = agents({ root, spawner: fakeClaude(() => undefined) });
  const nothing = await idle.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  assert.equal((await until(idle, nothing.id, ['done', 'failed', 'awaiting-push'])).status, 'nothing changed: Claude Code found nothing to fix');
});

test("review: in a worktree at the pull request's head with tools that only read, never in the user's checkout", async () => {
  const { root, api, origin, author } = conflicted();
  git(origin, 'update-ref', 'refs/pull/1/head', git(author, 'rev-parse', 'feat/x').trim());
  const claude = fakeClaude((cwd) => assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'feat\n', "the PR's head"));
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'review', scenario: null, options: OPTIONS });
  assert.equal((await until(a, run.id, ['done', 'failed'])).status, 'reviewed: the report is in the log');
  const { cwd, args, input } = claude.calls[0]!;
  assert.match(cwd, /\/\d+\/api-[0-9a-f]{8}$/);
  assert.notEqual(cwd, api);
  assert.notEqual(cwd, root);
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob', 'no Edit, Write or Bash');
  assert.match(input, /--- begin diff [0-9a-f]+ ---\ndiff --git/);
  assert.equal(git(api, 'status', '--porcelain'), '');
  await a.shutdown();
  assert.ok(!fs.existsSync(cwd), 'its worktree is removed');
});

test('review with no checkout: the diff alone, no tools, in an empty folder rather than the root', async () => {
  const { root } = conflicted();
  const claude = fakeClaude((cwd) => assert.deepEqual(fs.readdirSync(cwd), [], 'an empty folder'));
  const a = agents({ root, spawner: claude, of: null });
  const run = await a.start({ pr: PR, kind: 'review', scenario: null, options: OPTIONS });
  assert.equal((await until(a, run.id, ['done', 'failed'])).state, 'done');
  const { cwd, args } = claude.calls[0]!;
  assert.notEqual(cwd, root);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  await a.shutdown();
  assert.ok(!fs.existsSync(cwd));
});

test("review with Claudestrator: a task of its engine, followed by its state; githor's worktree is not used", async () => {
  const root = tmp('githor-cs-');
  let state: 'running' | 'done' = 'running';
  const started: unknown[] = [];
  const a = agents({
    root,
    spawner: fakeClaude(() => assert.fail('no Claude Code of githor')),
    claudestrator: {
      scenarios: async () => [{ id: 'pr-review', label: 'PR review', description: '' }],
      start: async (s) => (started.push(s), { taskId: 'pr-review-1', created: true, skipped: null }),
      tasks: async () => new Map([['pr-review-1', { state, status: state === 'done' ? 'Reviewed: 2 findings' : 'Reviewing', title: 'PR 1', branch: '', repos: [] }]]),
      stop: async () => undefined,
    },
  });
  const run = await a.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });
  assert.deepEqual(started, [{ url: 'https://github.com/acme/api/pull/1', scenario: 'pr-review' }]);
  assert.equal(run.taskId, 'pr-review-1');
  assert.equal(run.engine, 'claudestrator');
  state = 'done';
  await new Promise((res) => setTimeout(res, 3100));
  const end = (await a.list())[0]!;
  assert.deepEqual([end.state, end.status], ['done', 'Reviewed: 2 findings']);
});

test('a fork, or a repository with no checkout, is refused before anything runs', async () => {
  const root = tmp('githor-fork-');
  const spawner = fakeClaude(() => assert.fail('nothing runs'));
  const github = (fork: boolean): AgentsDeps['github'] => ({ view: async () => ({ ...DETAILS, fork }), failedLogs: async () => '', forWriting: async () => TEXT });
  const fork = new Agents({ runner: processRunner(), spawner, checkouts: local(root), github: github(true), claudestrator: null, claude: 'claude' });
  await assert.rejects(() => fork.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS }), { code: 'fork' });
  const none = new Agents({ runner: processRunner(), spawner, checkouts: local(root, null), github: github(false), claudestrator: null, claude: 'claude' });
  await assert.rejects(() => none.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS }), { code: 'no_checkout' });
  await assert.rejects(() => none.start({ pr: PR, kind: 'review', scenario: null, options: { model: 'gpt', effort: 'medium' } }), /unknown model/);
});

test('stop while fetching: Claude Code never starts, and no worktree is made', async () => {
  const { root, api } = conflicted();
  const claude = fakeClaude(() => assert.fail('no Claude Code after Stop'));
  const runner = heldFetch();
  const a = agents({ root, spawner: claude, runner, checkouts: local(root, 'api', runner) });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  await runner.reached;
  await a.stop(run.id);
  assert.equal((await a.list())[0]!.state, 'stopped');
  await a.shutdown();
  assert.equal(claude.calls.length, 0);
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id));
});

test('stop while Claude Code works: its worktree is removed only once it has exited', async () => {
  const { root, api } = conflicted();
  let there: boolean | null = null;
  const claude = fakeClaude(() => undefined, { hang: true, lingerMs: 100, onStopped: (cwd) => (there = fs.existsSync(cwd)) });
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  await at(a, run.id, /Claude Code/);
  await a.stop(run.id);
  await a.shutdown();
  assert.equal(there, true, 'still there while Claude Code was ending');
  assert.ok(!fs.existsSync(claude.calls[0]!.cwd), 'removed after');
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id));
});

test('Claude Code that does not end in time is stopped, and the run fails as timed out', async () => {
  const { root } = conflicted();
  const a = agents({ root, spawner: fakeClaude(() => undefined, { hang: true }), agentTimeoutMs: 200 });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  const end = await until(a, run.id, ['failed', 'done', 'awaiting-push']);
  assert.equal(end.state, 'failed');
  assert.match(end.status, /^Claude Code timed out/);
});

test('shutdown: a run Claude Code still works on is stopped and its worktree removed', async () => {
  const { root, api } = conflicted();
  let stopped = false;
  const claude = fakeClaude(() => undefined, { hang: true, onStopped: () => (stopped = true) });
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS });
  await at(a, run.id, /Claude Code/);
  await a.shutdown();
  assert.equal(stopped, true);
  assert.equal((await a.list())[0]!.status, 'githor ended');
  assert.ok(!fs.existsSync(claude.calls[0]!.cwd));
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id));
});

test("an agent's fetch waits for the repository's other writes: it never runs alongside Fetch all", async () => {
  const { root } = conflicted();
  const inner = processRunner();
  const spans: { cwd: string; from: number; to: number }[] = [];
  // A slow network: each fetch takes a while, long enough to overlap with another if nothing kept them apart.
  const runner: Runner = {
    async run(cmd, args, opts) {
      if (args[0] !== 'fetch') return inner.run(cmd, args, opts);
      const from = performance.now();
      await new Promise((res) => setTimeout(res, 150));
      const r = await inner.run(cmd, args, opts);
      spans.push({ cwd: opts.cwd, from, to: performance.now() });
      return r;
    },
  };
  const c = new Checkouts({ root, runner });
  await c.list();
  const a = agents({ root, spawner: fakeClaude(() => undefined), runner, checkouts: { root, localOf: () => 'api', repo: (n) => c.repo(n), path: (n) => c.path(n), write: (n, fn) => c.write(n, fn) } });
  const [, run] = await Promise.all([c.fetchAll(), a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS })]);
  await until(a, run.id, ['done', 'failed']);
  const mine = spans.filter((s) => s.cwd.endsWith(`${path.sep}api`)).sort((x, y) => x.from - y.from);
  assert.equal(mine.length, 2, 'Fetch all and the agent each fetched api');
  assert.ok(mine[0]!.to <= mine[1]!.from, `one after the other: ${JSON.stringify(mine)}`);
});

/** `feat/x` on origin and in the `api` checkout changes a.txt; main moved on with a conflicting change since. */
function behind(): { root: string; api: string; author: string; origin: string } {
  const w = world();
  const api = w.clone('api');
  git(api, 'switch', '-q', '-c', 'feat/x');
  pushCommit({ dir: api, branch: 'feat/x', file: 'a.txt', text: 'feat\n' });
  const author = w.clone('author');
  pushCommit({ dir: author, branch: 'main', file: 'a.txt', text: 'main\n' });
  return { root: w.root, api, author, origin: w.origin };
}

const sha = (dir: string, ref: string): string => git(dir, 'rev-parse', ref).trim();

/** Someone else pushes a commit to origin's feat/x that the `api` checkout has not fetched. */
function pushedByOthers(author: string): void {
  git(author, 'fetch', '-q', 'origin');
  git(author, 'switch', '-q', '-c', 'feat/x', 'origin/feat/x');
  pushCommit({ dir: author, branch: 'feat/x', file: 'b.txt', text: 'theirs\n' });
}

test('rebase: onto origin/main in a worktree, conflicts resolved, the branch moved, origin replaced only once confirmed', async () => {
  const { root, api, origin } = behind();
  const before = sha(origin, 'refs/heads/feat/x');
  const claude = fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n'));
  const a = agents({ root, spawner: claude });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  assert.deepEqual([run.kind, run.branch], ['rebase', { repo: 'api', name: 'feat/x', onto: 'main' }]);
  const waiting = await until(a, run.id, ['awaiting-push', 'failed', 'done']);
  assert.equal(waiting.state, 'awaiting-push', waiting.status);
  assert.equal(waiting.force, true);
  assert.match(waiting.pending ?? '', /change a\.txt/);
  assert.match(claude.calls[0]!.input, /Rebasing feat\/x onto main stopped with conflicts/);
  assert.match(claude.calls[0]!.input, /--- begin the commit applied [0-9a-f]+ ---\nchange a\.txt\n/);

  // The checkout is on feat/x: its branch and working tree follow the rebase; origin does not yet.
  assert.equal(fs.readFileSync(path.join(api, 'a.txt'), 'utf8'), 'main\nfeat\n');
  assert.equal(git(api, 'merge-base', '--is-ancestor', 'origin/main', 'feat/x'), '');
  assert.equal(sha(origin, 'refs/heads/feat/x'), before);

  const pushed = await a.push(run.id, true);
  assert.equal(pushed.state, 'done', pushed.status);
  assert.equal(sha(origin, 'refs/heads/feat/x'), sha(api, 'refs/heads/feat/x'));
  await a.shutdown();
  const cwd = claude.calls[0]!.cwd;
  assert.ok(!cwd.includes(`${path.sep}.git${path.sep}`), `Claude Code works outside .git, where it may write: ${cwd}`);
  assert.ok(!fs.existsSync(cwd), 'its worktree is removed');
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id), 'and git forgets it');
});

test('rebase: a branch someone pushed to meanwhile is not replaced', async () => {
  const { root, author } = behind();
  const a = agents({ root, spawner: fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n')) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  await until(a, run.id, ['awaiting-push']);
  pushedByOthers(author);
  const r = await a.push(run.id, true);
  assert.equal(r.state, 'failed');
  assert.match(r.status, /push refused/);
});

test("rebase: origin's branch with commits the local one has not is refused before anything moves", async () => {
  const { root, api, author, origin } = behind();
  pushedByOthers(author);
  write(api, 'c.txt', 'mine\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'mine');
  const [local, remote] = [sha(api, 'refs/heads/feat/x'), sha(origin, 'refs/heads/feat/x')];
  const a = agents({ root, spawner: fakeClaude(() => assert.fail('nothing to resolve: refused first')) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  const end = await until(a, run.id, ['failed', 'done', 'awaiting-push']);
  assert.equal(end.state, 'failed');
  assert.match(end.status, /origin's feat\/x has 1 commit\(s\) that yours has not/);
  assert.deepEqual([sha(api, 'refs/heads/feat/x'), sha(origin, 'refs/heads/feat/x')], [local, remote], 'nothing moved, here or on origin');
});

test("rebase: a local branch behind origin's, with nothing of its own, is rebased from origin's: its commits are kept", async () => {
  const { root, api, author, origin } = behind();
  pushedByOthers(author);
  const a = agents({ root, spawner: fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n')) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  const waiting = await until(a, run.id, ['awaiting-push', 'failed', 'done']);
  assert.equal(waiting.state, 'awaiting-push', waiting.status);
  assert.equal(git(api, 'show', 'feat/x:b.txt'), 'theirs\n', "the commit only origin had is in the result");
  assert.equal((await a.push(run.id, true)).state, 'done');
  assert.equal(git(origin, 'show', 'feat/x:b.txt'), 'theirs\n', 'and stays on origin');
});

test('rebase: a branch checked out in another worktree is not moved under it', async () => {
  const { root, api } = behind();
  git(api, 'switch', '-q', 'main');
  const other = path.join(tmp('githor-other-'), 'wt');
  git(api, 'worktree', 'add', '-q', other, 'feat/x');
  const before = sha(api, 'refs/heads/feat/x');
  const a = agents({ root, spawner: fakeClaude(() => assert.fail('refused first')) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  const end = await until(a, run.id, ['failed', 'done', 'awaiting-push']);
  assert.equal(end.state, 'failed');
  assert.match(end.status, /checked out in another worktree/);
  assert.equal(sha(api, 'refs/heads/feat/x'), before);
});

test('rebase: stopped while fetching, the branch does not move', async () => {
  const { root, api } = behind();
  const before = sha(api, 'refs/heads/feat/x');
  const runner = heldFetch();
  const a = agents({ root, spawner: fakeClaude(() => assert.fail('no Claude Code after Stop')), runner, checkouts: local(root, 'api', runner) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  await runner.reached;
  await a.stop(run.id);
  await a.shutdown();
  assert.equal(sha(api, 'refs/heads/feat/x'), before);
  assert.equal((await a.list())[0]!.state, 'stopped');
});

test('rebase: one on top already, one not on origin, one checked out with changes', async () => {
  const w = world();
  const api = w.clone('api');
  git(api, 'switch', '-q', '-c', 'local-only');
  write(api, 'c.txt', 'c\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'add c');
  const a = agents({ root: w.root, spawner: fakeClaude(() => assert.fail('no conflict, no Claude Code')) });

  const top = await a.rebase({ repo: 'api', branch: 'local-only', options: OPTIONS });
  assert.match((await until(a, top.id, ['done', 'failed'])).status, /on top of origin\/main already/);

  const author = w.clone('author');
  pushCommit({ dir: author, branch: 'main', file: 'd.txt', text: 'd\n' });
  const moved = await a.rebase({ repo: 'api', branch: 'local-only', options: OPTIONS });
  const end = await until(a, moved.id, ['done', 'failed', 'awaiting-push']);
  assert.deepEqual([end.state, end.status], ['done', 'rebased onto main; local-only is not on origin, so there is nothing to push']);
  assert.ok(fs.existsSync(path.join(api, 'd.txt')), "main's change is under it now");

  write(api, 'c.txt', 'changed\n');
  await assert.rejects(() => a.rebase({ repo: 'api', branch: 'local-only', options: OPTIONS }), { code: 'dirty' });
  await assert.rejects(() => a.rebase({ repo: 'api', branch: 'main', options: OPTIONS }), { code: 'same_branch' });
});

test("worktrees: their folder is the user's alone, and a link or another user's folder is refused", async () => {
  const base = tmp('githor-private-');
  const dir = path.join(base, 'githor-worktrees');
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  await privateDir({ dir });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'closed to others');
  const fresh = path.join(base, 'fresh');
  await privateDir({ dir: fresh });
  assert.equal(fs.statSync(fresh).mode & 0o777, 0o700);
  const link = path.join(base, 'link');
  fs.symlinkSync(dir, link);
  await assert.rejects(() => privateDir({ dir: link }), { code: 'unsafe_worktrees' });
  await assert.rejects(() => privateDir({ dir, uid: (process.getuid?.() ?? 0) + 1 }), { code: 'unsafe_worktrees' });
});

test('sweep: the folders of githor processes that ended are removed, those of running ones kept', async () => {
  const base = tmp('githor-sweep-');
  const live = path.join(base, String(process.ppid), 'api-aaaaaaaa');
  const dead = path.join(base, '999999999', 'api-bbbbbbbb');
  for (const d of [live, dead]) fs.mkdirSync(d, { recursive: true });
  await agents({ root: tmp('githor-root-'), spawner: fakeClaude(() => undefined), worktrees: base }).sweep();
  assert.ok(fs.existsSync(live), 'a githor that still runs keeps its worktrees');
  assert.ok(!fs.existsSync(path.dirname(dead)));
});

/** git as it is, but for the commands `over` answers itself (null: git's own answer). */
function gitBut(over: (args: readonly string[], opts: Parameters<Runner['run']>[2]) => Promise<RunResult> | RunResult | null): Runner & { seen: string[][] } {
  const inner = processRunner();
  const seen: string[][] = [];
  return {
    seen,
    async run(cmd, args, opts) {
      seen.push([...args]);
      return (await over(args, opts)) ?? inner.run(cmd, args, opts);
    },
  };
}
const refused = (stderr: string): RunResult => ({ code: 1, stdout: '', stderr, timedOut: false });

/** Until the run's log says it: what is logged after the run ended (its worktree removed). */
async function logged(a: Agents, id: string, text: RegExp): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const { text: log } = a.log(id, 0);
    if (text.test(log)) return log;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error(`run ${id} never logged ${String(text)}: ${a.log(id, 0).text}`);
}

test('dismiss: a run that works must be stopped first; a finished one goes from the list with its worktree', async () => {
  const { root, api } = conflicted();
  const claude = fakeClaude(() => undefined, { hang: true });
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS });
  await at(a, run.id, /Claude Code/);

  assert.throws(() => a.dismiss(run.id), { code: 'running' });
  await a.stop(run.id);
  a.dismiss(run.id);

  assert.deepEqual(await a.list(), []);
  assert.throws(() => a.log(run.id, 0), { code: 'no_run' });
  assert.throws(() => a.dismiss('nope'), { code: 'no_run' });
  for (let i = 0; i < 200 && fs.existsSync(claude.calls[0]!.cwd); i++) await new Promise((res) => setTimeout(res, 10));
  assert.ok(!fs.existsSync(claude.calls[0]!.cwd), 'its worktree is removed');
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id));
});

test('log: read from where the page stopped; past a megabyte the start is dropped, and what was read before still counts', async () => {
  const { root } = conflicted();
  const big = 'x'.repeat(400 * 1024);
  const spawner: Spawner = {
    spawn(): Live {
      const lines: ((l: string) => void)[] = [];
      const exits: ((end: { code: number; timedOut: boolean }) => void)[] = [];
      setImmediate(() => {
        ['first', big, big, big, 'last'].forEach((l) => lines.forEach((f) => f(l)));
        exits.forEach((f) => f({ code: 0, timedOut: false }));
      });
      return { onLine: (f) => void lines.push(f), onExit: (f) => void exits.push(f) };
    },
  };
  const a = agents({ root, spawner });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  await until(a, run.id, ['done', 'failed']);

  const all = a.log(run.id, 0);
  assert.ok(all.text.length <= 1024 * 1024, `${all.text.length} characters kept`);
  assert.doesNotMatch(all.text, /^first/m, 'the start is dropped');
  assert.match(all.text, /^last$/m);
  assert.ok(all.next > all.text.length, 'next counts what was dropped');
  assert.deepEqual(a.log(run.id, all.next), { text: '', next: all.next }, 'nothing new');
  assert.equal(a.log(run.id, all.next - 5).text, all.text.slice(-5));
});

test('cleanup: a worktree git will not remove is deleted and forgotten; one that cannot be removed at all is logged', async () => {
  const { root, api } = conflicted();
  const claude = fakeClaude(() => undefined);
  const stubborn = gitBut((args) => (args[0] === 'worktree' && args[1] === 'remove' ? refused('fatal: validation failed') : null));
  const a = agents({ root, spawner: claude, runner: stubborn, checkouts: local(root, 'api', stubborn) });
  const run = await a.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  await until(a, run.id, ['done', 'failed']);
  await a.shutdown();

  assert.ok(!fs.existsSync(claude.calls[0]!.cwd), 'its folder is deleted');
  assert.doesNotMatch(worktreesOf(api), new RegExp(run.id), 'and git forgets it');
  assert.ok(stubborn.seen.some((s) => s.join(' ') === 'worktree prune'));

  const broken = gitBut((args) => (args[0] === 'worktree' && args[1] === 'remove' ? Promise.reject(new Error('EIO: i/o error')) : null));
  const b = agents({ root, spawner: fakeClaude(() => undefined), runner: broken, checkouts: local(root, 'api', broken) });
  const second = await b.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  await until(b, second.id, ['done', 'failed']);
  assert.match(await logged(b, second.id, /could not remove/), /could not remove .*: EIO: i\/o error/);
});

test('worktrees: a base folder githor may not use fails the run, and the next run tries it again', async () => {
  const base = tmp('githor-base-');
  const worktrees = path.join(base, 'githor-worktrees');
  fs.symlinkSync(tmp('githor-elsewhere-'), worktrees);
  const a = agents({ root: tmp('githor-root-'), spawner: fakeClaude(() => undefined), of: null, worktrees });

  const first = await a.start({ pr: PR, kind: 'review', scenario: null, options: OPTIONS });
  const failed = await until(a, first.id, ['done', 'failed']);
  assert.equal(failed.state, 'failed');
  assert.match(failed.status, /is not a folder: githor puts no worktree there/);

  fs.unlinkSync(worktrees);
  const second = await a.start({ pr: PR, kind: 'review', scenario: null, options: OPTIONS });
  assert.equal((await until(a, second.id, ['done', 'failed'])).state, 'done');
});

const task = (over: Partial<TaskLine> = {}): TaskLine => ({ state: 'running', status: '', title: 'A task', branch: '', repos: [], ...over });

function engine(tasks: () => Promise<Map<string, TaskLine>>, started: { created: boolean; skipped: 'running' | 'reviewed' | null } = { created: true, skipped: null }) {
  const stopped: string[] = [];
  const cs: NonNullable<AgentsDeps['claudestrator']> = {
    scenarios: async () => [{ id: 'pr-review', label: 'PR review', description: '' }],
    start: async () => ({ taskId: 'task-1', ...started }),
    tasks,
    stop: async (id) => void stopped.push(id),
  };
  return { stopped, a: agents({ root: tmp('githor-cs-'), spawner: fakeClaude(() => assert.fail('no Claude Code of githor')), claudestrator: cs }) };
}

test("claudestrator: a task that waits for you says so; one that runs says what it does, or that it runs", async () => {
  const waiting = engine(async () => new Map([['task-1', task({ state: 'waiting', status: 'Approve the push' })]])).a;
  await waiting.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });
  assert.equal((await waiting.list())[0]?.status, 'waits for your answer in Claudestrator: Approve the push');

  const running = engine(async () => new Map([['task-1', task()]])).a;
  await running.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });
  assert.equal((await running.list())[0]?.status, 'runs in Claudestrator');

  const unreachable = engine(() => Promise.reject(new Error('claudestrator is gone'))).a;
  const r = await unreachable.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });
  assert.deepEqual((await unreachable.list()).map((x) => [x.state, x.status]), [['running', r.status]], 'its tasks unreadable, the run stays as it was');
});

test('claudestrator: a commit reviewed already, or a review under way, is not started again; an open task goes on', async () => {
  const reviewed = engine(async () => new Map(), { created: false, skipped: 'reviewed' }).a;
  const one = await reviewed.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });
  assert.deepEqual([one.state, one.status], ['done', 'this commit was reviewed already']);

  const busy = engine(async () => new Map(), { created: false, skipped: 'running' }).a;
  assert.equal((await busy.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS })).status, 'already under review');

  const goesOn = engine(async () => new Map(), { created: false, skipped: null }).a;
  assert.equal((await goesOn.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS })).status, 'goes on in Claudestrator (pr-review)');
});

test("claudestrator: Stop stops its task; githor's scenarios are Claudestrator's, or none without it", async () => {
  const { a, stopped } = engine(async () => new Map());
  const run = await a.start({ pr: PR, kind: 'review', scenario: 'pr-review', options: OPTIONS });

  await a.stop(run.id);

  assert.deepEqual(stopped, ['task-1']);
  assert.equal((await a.list())[0]?.state, 'stopped');
  assert.deepEqual(await a.scenarios(), [{ id: 'pr-review', label: 'PR review', description: '' }]);
  assert.deepEqual(await agents({ root: tmp('githor-root-'), spawner: fakeClaude(() => undefined) }).scenarios(), []);
});

/** A branch `feat/x` on origin with a file of its own, and origin's main moved on with another: no conflict. */
function apart(): { root: string; api: string } {
  const w = world();
  const api = w.clone('api');
  git(api, 'switch', '-q', '-c', 'feat/x');
  pushCommit({ dir: api, branch: 'feat/x', file: 'c.txt', text: 'c\n' });
  pushCommit({ dir: w.clone('author'), branch: 'main', file: 'd.txt', text: 'd\n' });
  return { root: w.root, api };
}

test('rebase: a stop with nothing to apply is skipped; a stop git explains otherwise fails the run', async () => {
  const { root } = apart();
  let first = true;
  const emptyOnce = gitBut((args, opts) => {
    if (args[0] !== 'rebase') return null;
    if (first) return (first = false), refused('The previous cherry-pick is now empty, possibly due to conflict resolution.');
    // What --skip leaves: the rest of the rebase, done.
    return args[1] === '--skip' ? processRunner().run('git', ['rebase', 'refs/remotes/origin/main'], opts) : null;
  });
  const a = agents({ root, spawner: fakeClaude(() => assert.fail('no conflict, no Claude Code')), runner: emptyOnce, checkouts: local(root, 'api', emptyOnce) });
  const skipped = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  assert.equal((await until(a, skipped.id, ['awaiting-push', 'failed', 'done'])).state, 'awaiting-push');
  assert.ok(emptyOnce.seen.some((s) => s.join(' ') === 'rebase --skip'));

  const fresh = apart().root;
  const hooked = gitBut((args) => (args[0] === 'rebase' ? refused('error: the pre-rebase hook refused to rebase.') : null));
  const b = agents({ root: fresh, spawner: fakeClaude(() => assert.fail('no conflict, no Claude Code')), runner: hooked, checkouts: local(fresh, 'api', hooked) });
  const run = await b.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  const end = await until(b, run.id, ['awaiting-push', 'failed', 'done']);
  assert.deepEqual([end.state, end.status], ['failed', 'git rebase: the pre-rebase hook refused to rebase.']);
});

test('rebase: one that stops more than a hundred times is given up, to be rebased by hand', async () => {
  const { root } = behind();
  const endless = gitBut((args) => {
    if (args[0] === 'rebase') return refused('CONFLICT (content): Merge conflict in a.txt');
    if (args.join(' ') === 'diff --name-only --diff-filter=U') return { code: 0, stdout: 'a.txt\n', stderr: '', timedOut: false };
    return null;
  });
  const claude = fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'resolved\n'));
  const a = agents({ root, spawner: claude, runner: endless, checkouts: local(root, 'api', endless) });

  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  let end = await until(a, run.id, ['awaiting-push', 'failed', 'done']).catch(() => null);
  for (let i = 0; !end && i < 50; i++) end = await until(a, run.id, ['awaiting-push', 'failed', 'done']).catch(() => null);

  assert.deepEqual([end?.state, end?.status], ['failed', 'more than 100 stops: rebase it by hand']);
  assert.equal(claude.calls.length, 100);
});

test("claudestrator: the unfinished tasks of a repository, by the branch each works on; an unreachable one has none", async () => {
  const { a } = engine(async () => new Map([['SHOP-1', task({ title: 'Guest checkout', branch: 'feat/guest', repos: ['api', 'web'] })], ['SHOP-2', task({ branch: 'feat/old', repos: ['api'], state: 'done' })], ['SHOP-3', task({ branch: 'feat/b', repos: ['web'] })], ['SHOP-4', task({ repos: ['api'] })]]));
  assert.deepEqual([...(await a.tasksIn('api'))], [['feat/guest', { id: 'SHOP-1', title: 'Guest checkout' }]]);
  assert.equal((await engine(() => Promise.reject(new Error('gone'))).a.tasksIn('api')).size, 0);
  assert.equal((await agents({ root: tmp('githor-none-'), spawner: fakeClaude(() => undefined) }).tasksIn('api')).size, 0);
});
