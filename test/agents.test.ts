// Agents on real throwaway repositories, with Claude Code and GitHub faked at their edges.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { Run } from '../src/shared/api.js';
import { Agents, type AgentsDeps } from '../src/server/agents.js';
import type { Live, Spawner } from '../src/server/claude.js';
import { Checkouts } from '../src/server/checkouts.js';
import { processRunner } from '../src/server/exec.js';
import { git, pushCommit, tmp, world, write } from './helpers.js';

const PR = { owner: 'acme', repo: 'api', number: 1 };
const OPTIONS = { model: 'sonnet', effort: 'medium' as const };

/** Claude Code that does `work` in the folder it runs in, then exits with `code`; the arguments it got are kept. */
function fakeClaude(work: (cwd: string) => void, code = 0): Spawner & { calls: { args: readonly string[]; cwd: string }[] } {
  const calls: { args: readonly string[]; cwd: string }[] = [];
  return {
    calls,
    spawn(_cmd, args, { cwd }): Live {
      calls.push({ args, cwd });
      const lines: ((l: string) => void)[] = [];
      const exits: ((c: number) => void)[] = [];
      setImmediate(() => {
        work(cwd);
        lines.forEach((f) => f(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Resolved a.txt.' }] } })));
        exits.forEach((f) => f(code));
      });
      return { onLine: (f) => void lines.push(f), onExit: (f) => void exits.push(f), kill: () => undefined };
    },
  };
}

/** A pull request `feat/x` into `main` that conflicts in a.txt, and a checkout `api` of it under the root. */
function conflicted(): { root: string; api: string; author: string } {
  const w = world();
  const author = w.clone('author');
  git(author, 'switch', '-q', '-c', 'feat/x');
  pushCommit({ dir: author, branch: 'feat/x', file: 'a.txt', text: 'feat\n' });
  pushCommit({ dir: author, branch: 'main', file: 'a.txt', text: 'main\n' });
  const api = w.clone('api');
  return { root: w.root, api, author };
}

function agents({ root, spawner, claudestrator = null }: { root: string; spawner: Spawner; claudestrator?: AgentsDeps['claudestrator'] }): Agents {
  return new Agents({
    runner: processRunner(),
    spawner,
    checkouts: local(root),
    github: { view: async () => ({ title: 'feat: x', url: 'https://github.com/acme/api/pull/1', head: 'feat/x', base: 'main', fork: false }), failedLogs: async () => 'test failed' },
    claudestrator,
    claude: 'claude',
    worktrees: tmp('githor-wt-'),
  });
}

/** The real checkouts of the root, with `api` taken for the pull requests' repository (its origin is a folder). */
function local(root: string, of: string | null = 'api'): AgentsDeps['checkouts'] {
  const c = new Checkouts({ root, runner: processRunner() });
  return { root, localOf: () => of, repo: (n) => c.repo(n), path: (n) => c.path(n), write: (n, fn) => c.write(n, fn) };
}

async function until(a: Agents, id: string, states: Run['state'][]): Promise<Run> {
  for (let i = 0; i < 200; i++) {
    const r = (await a.list()).find((x) => x.id === id);
    if (r && states.includes(r.state)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error(`run ${id} never reached ${states.join(' or ')}`);
}

test('resolve conflict: merged in a worktree of its own, resolved, committed, and pushed only once confirmed', async () => {
  const { root, api, author } = conflicted();
  const claude = fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n'));
  const a = agents({ root, spawner: claude });
  const run = await a.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS });
  const ready = await until(a, run.id, ['awaiting-push', 'failed']);
  assert.equal(ready.state, 'awaiting-push', ready.status);
  assert.match(ready.pending ?? '', /a\.txt/);
  assert.match(claude.calls[0]!.cwd, /githor-wt-[^/]+\/api-[0-9a-f]{8}$/, "Claude Code works in githor's worktree, outside .git");
  assert.ok(claude.calls[0]!.args.includes('acceptEdits'));
  assert.equal(git(api, 'branch', '--show-current').trim(), 'main', "the user's checkout stays where it was");
  assert.equal(git(api, 'status', '--porcelain'), '', 'and clean');

  await assert.rejects(() => a.push(run.id, false), { code: 'needs_confirmation' });
  const pushed = await a.push(run.id, true);
  assert.equal(pushed.state, 'done', pushed.status);
  git(author, 'fetch', '-q', 'origin');
  assert.equal(git(author, 'show', 'origin/feat/x:a.txt'), 'main\nfeat\n');
  assert.equal(git(author, 'rev-list', '--count', 'origin/feat/x', '^origin/main'), '2\n', 'the merge commit sits on the PR branch');
  await new Promise((res) => setTimeout(res, 200));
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
  assert.match(claude.calls[0]!.args[1]!, /test failed/);
  assert.match(ready.pending ?? '', /make the failing checks of #1 pass/);

  const idle = agents({ root, spawner: fakeClaude(() => undefined) });
  const nothing = await idle.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS });
  assert.equal((await until(idle, nothing.id, ['done', 'failed', 'awaiting-push'])).status, 'nothing changed: Claude Code found nothing to fix');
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
      tasks: async () => new Map([['pr-review-1', { state, status: state === 'done' ? 'Reviewed: 2 findings' : 'Reviewing' }]]),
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
  const fork = new Agents({ runner: processRunner(), spawner, checkouts: local(root), github: { view: async () => ({ title: 't', url: 'u', head: 'h', base: 'main', fork: true }), failedLogs: async () => '' }, claudestrator: null, claude: 'claude' });
  await assert.rejects(() => fork.start({ pr: PR, kind: 'resolve-conflict', scenario: null, options: OPTIONS }), { code: 'fork' });
  const none = new Agents({ runner: processRunner(), spawner, checkouts: local(root, null), github: { view: async () => ({ title: 't', url: 'u', head: 'h', base: 'main', fork: false }), failedLogs: async () => '' }, claudestrator: null, claude: 'claude' });
  await assert.rejects(() => none.start({ pr: PR, kind: 'fix-checks', scenario: null, options: OPTIONS }), { code: 'no_checkout' });
  await assert.rejects(() => none.start({ pr: PR, kind: 'review', scenario: null, options: { model: 'gpt', effort: 'medium' } }), /unknown model/);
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
  assert.match(String(claude.calls[0]!.args[1]), /Rebasing feat\/x onto main stopped with conflicts while applying the commit "change a\.txt"/);

  // The checkout is on feat/x: its branch and working tree follow the rebase; origin does not yet.
  assert.equal(fs.readFileSync(path.join(api, 'a.txt'), 'utf8'), 'main\nfeat\n');
  assert.equal(git(api, 'merge-base', '--is-ancestor', 'origin/main', 'feat/x'), '');
  assert.equal(sha(origin, 'refs/heads/feat/x'), before);

  const pushed = await a.push(run.id, true);
  assert.equal(pushed.state, 'done', pushed.status);
  assert.equal(sha(origin, 'refs/heads/feat/x'), sha(api, 'refs/heads/feat/x'));
  const cwd = claude.calls[0]!.cwd;
  assert.ok(!cwd.includes(`${path.sep}.git${path.sep}`), `Claude Code works outside .git, where it may write: ${cwd}`);
  assert.ok(!fs.existsSync(cwd), 'its worktree is removed');
  assert.doesNotMatch(git(api, 'worktree', 'list'), new RegExp(run.id), 'and git forgets it');
});

test('rebase: a branch someone pushed to meanwhile is not replaced', async () => {
  const { root, author } = behind();
  const a = agents({ root, spawner: fakeClaude((cwd) => fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\nfeat\n')) });
  const run = await a.rebase({ repo: 'api', branch: 'feat/x', options: OPTIONS });
  await until(a, run.id, ['awaiting-push']);
  git(author, 'fetch', '-q', 'origin');
  git(author, 'switch', '-q', '-c', 'feat/x', 'origin/feat/x');
  pushCommit({ dir: author, branch: 'feat/x', file: 'b.txt', text: 'theirs\n' });
  const r = await a.push(run.id, true);
  assert.equal(r.state, 'failed');
  assert.match(r.status, /push refused/);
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
