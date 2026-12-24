import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { Checkouts, parseBranches, parseRemote, parseStatus } from '../src/server/checkouts.js';
import { processRunner } from '../src/server/exec.js';
import { git, pushCommit, world, write } from './helpers.js';

test('status: branch, sync and each kind of change come from one porcelain v2 read', () => {
  const s = parseStatus(['# branch.oid 0123456789abcdef', '# branch.head feat/x', '# branch.upstream origin/feat/x', '# branch.ab +2 -3', '1 M. N... 100644 100644 100644 a b f1', '1 .M N... 100644 100644 100644 a b f2', '1 MM N... 100644 100644 100644 a b f3', 'u UU N... 1 2 3 4 a b c f4', '? new.txt', ''].join('\n'));
  assert.deepEqual(s, { branch: 'feat/x', head: '0123456', upstream: 'origin/feat/x', ahead: 2, behind: 3, gone: false, changes: { staged: 2, modified: 2, untracked: 1, conflicted: 1 } });
});

test('status: an upstream git names without ahead/behind is gone; a detached HEAD has no branch', () => {
  assert.equal(parseStatus('# branch.oid abcdef0123\n# branch.head feat/x\n# branch.upstream origin/feat/x\n').gone, true);
  const detached = parseStatus('# branch.oid abcdef0123\n# branch.head (detached)\n');
  assert.equal(detached.branch, null);
  assert.equal(detached.gone, false, 'no upstream at all is not gone');
});

test('branches: tracking, gone and merged read from for-each-ref', () => {
  const b = parseBranches(['main\torigin/main\t\t*\t1700000000', 'feat/a\torigin/feat/a\tahead 1, behind 2\t \t1700000100', 'old\torigin/old\tgone\t \t1600000000', 'local\t\t\t \t1700000200'].join('\n'), new Set(['old']));
  assert.deepEqual(
    b.map((x) => [x.name, x.current, x.ahead, x.behind, x.gone, x.merged, x.upstream]),
    [
      ['feat/a', false, 1, 2, false, false, 'origin/feat/a'],
      ['local', false, 0, 0, false, false, null],
      ['main', true, 0, 0, false, false, 'origin/main'],
      ['old', false, 0, 0, true, true, 'origin/old'],
    ]
  );
});

test('remote: ssh, https and an ssh host alias all name the same GitHub repository', () => {
  const want = { host: 'github.com', owner: 'appstead', name: 'githor' };
  assert.deepEqual(parseRemote('git@github.com:appstead/githor.git'), want);
  assert.deepEqual(parseRemote('https://github.com/appstead/githor'), want);
  assert.deepEqual(parseRemote('ssh://git@github.com/appstead/githor.git'), want);
  assert.deepEqual(parseRemote('git@github.com-work:appstead/githor.git\n'), want);
  assert.equal(parseRemote('/local/path/repo.git'), null);
});

test('checkouts: lists the repositories under the root with what git says of each', async () => {
  const w = world();
  const a = w.clone('a');
  w.clone('b');
  fs.mkdirSync(path.join(w.root, 'not-a-repo'));
  write(a, 'a.txt', 'changed\n');
  write(a, 'new.txt', 'x\n');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  const repos = await c.list();
  assert.deepEqual(repos.map((r) => r.name), ['a', 'b']);
  const ra = repos[0]!;
  assert.equal(ra.branch, 'main');
  assert.equal(ra.defaultBranch, 'main');
  assert.deepEqual(ra.changes, { staged: 0, modified: 1, untracked: 1, conflicted: 0 });
  assert.equal(repos[1]!.ahead + repos[1]!.behind, 0);
});

test('update: fast-forwards the current branch; update main fetches into a main that is not checked out', async () => {
  const w = world();
  const a = w.clone('a');
  const other = w.clone('other');
  git(a, 'switch', '-q', '-c', 'feat/x');
  pushCommit({ dir: other, branch: 'main', file: 'b.txt', text: 'two\n' });
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  const out = await c.updateMain();
  assert.ok(out.every((o) => o.ok), JSON.stringify(out));
  assert.equal(git(a, 'rev-parse', 'main'), git(other, 'rev-parse', 'main'), 'main of a moved without being checked out');
  assert.equal(git(a, 'branch', '--show-current').trim(), 'feat/x', 'and the branch a is on stays');
});

test('clean: a merged branch goes with -d, a gone one with -D, the current one never; nothing goes unconfirmed', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'branch', 'merged-one');
  git(a, 'switch', '-q', '-c', 'feat/gone');
  write(a, 'g.txt', 'g\n');
  git(a, 'add', '.');
  git(a, 'commit', '-q', '-m', 'g');
  git(a, 'push', '-q', '-u', 'origin', 'feat/gone');
  git(a, 'push', '-q', 'origin', '--delete', 'feat/gone');
  git(a, 'switch', '-q', 'main');
  git(a, 'fetch', '-q', '--prune');
  git(a, 'switch', '-q', '-c', 'current');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  const found = await c.cleanCandidates();
  assert.deepEqual(found.map((f) => [f.branch, f.why]).sort(), [['feat/gone', 'gone'], ['merged-one', 'merged']]);
  await assert.rejects(() => c.cleanBranches(found, false), { code: 'needs_confirmation' });
  const out = await c.cleanBranches(found, true);
  assert.ok(out.every((o) => o.ok), JSON.stringify(out));
  assert.deepEqual(git(a, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort(), ['current', 'main']);
});

test('delete: an unmerged branch asks for force; the checked-out one is refused', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'switch', '-q', '-c', 'work');
  write(a, 'w.txt', 'w\n');
  git(a, 'add', '.');
  git(a, 'commit', '-q', '-m', 'w');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  await assert.rejects(() => c.deleteBranch({ repo: 'a', branch: 'work', force: false, confirmed: true }), { code: 'current_branch' });
  git(a, 'switch', '-q', 'main');
  const first = await c.deleteBranch({ repo: 'a', branch: 'work', force: false, confirmed: true });
  assert.equal(first.ok, false);
  assert.equal(first.unmerged, true);
  assert.equal((await c.deleteBranch({ repo: 'a', branch: 'work', force: true, confirmed: true })).ok, true);
  await assert.rejects(() => c.branches('../outside'), { code: 'no_repo' }, 'only a repository under the root');
});

test('clean: a gone branch says how many commits only it has, and one that changed since it was shown is left', async () => {
  const w = world();
  const a = w.clone('a');
  const gone = (branch: string, file: string): void => {
    git(a, 'switch', '-q', '-c', branch, 'main');
    write(a, file, `${file}\n`);
    git(a, 'add', '.');
    git(a, 'commit', '-q', '-m', file);
    git(a, 'push', '-q', '-u', 'origin', branch);
    git(a, 'push', '-q', 'origin', '--delete', branch);
  };
  gone('feat/own', 'own.txt');
  gone('feat/picked', 'picked.txt');
  // Its change went into main as a commit of its own (a rebase merge): nothing is lost with it.
  git(a, 'switch', '-q', 'main');
  git(a, 'cherry-pick', '-x', 'feat/picked');
  git(a, 'push', '-q', 'origin', 'main');
  git(a, 'fetch', '-q', '--prune');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  const found = await c.cleanCandidates();
  assert.deepEqual(found.map((f) => [f.branch, f.why, f.unique]).sort(), [['feat/own', 'gone', 1], ['feat/picked', 'gone', 0]]);

  const shownAsMerged = { repo: 'a', branch: 'feat/own', why: 'merged' as const, unique: 0 };
  const [out] = await c.cleanBranches([shownAsMerged], true);
  assert.equal(out!.ok, false);
  assert.match(git(a, 'branch', '--list', 'feat/own'), /feat\/own/, 'still there: -D would have dropped what the page never showed');
});

test('checkout: switches to a branch of the repository; a branch it does not have is refused before git runs', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'branch', 'feat/x');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();

  assert.deepEqual(await c.checkout('a', 'feat/x'), { repo: 'a', ok: true, message: 'on feat/x' });
  assert.equal(git(a, 'branch', '--show-current').trim(), 'feat/x');
  await assert.rejects(() => c.checkout('a', 'nope'), { code: 'no_branch' });
  await assert.rejects(() => c.checkout('elsewhere', 'main'), { code: 'no_repo' });
});

test('checkout: a change git would overwrite stops it, and the working tree keeps the change', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'switch', '-q', '-c', 'feat/x');
  write(a, 'a.txt', 'on feat/x\n');
  git(a, 'commit', '-qam', 'x');
  git(a, 'switch', '-q', 'main');
  write(a, 'a.txt', 'my edit\n');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();

  const out = await c.checkout('a', 'feat/x');

  assert.equal(out.ok, false);
  assert.match(out.message, /overwritten/);
  assert.equal(fs.readFileSync(path.join(a, 'a.txt'), 'utf8'), 'my edit\n');
});

test('delete: a branch that is not there is refused; a branch goes only confirmed', async () => {
  const w = world();
  w.clone('a');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();

  await assert.rejects(() => c.deleteBranch({ repo: 'a', branch: 'nope', force: true, confirmed: true }), { code: 'no_branch' });
  await assert.rejects(() => c.deleteBranch({ repo: 'a', branch: 'main', force: true, confirmed: false }), { code: 'needs_confirmation' });
});

test('update: a detached HEAD, a branch with no upstream and one whose upstream is gone are each left, saying why', async () => {
  const w = world();
  const a = w.clone('a');
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  git(a, 'switch', '-q', '--detach');
  assert.deepEqual(await c.updateRepo('a'), { repo: 'a', ok: false, message: 'HEAD is detached: check out a branch first' });
  git(a, 'switch', '-q', '-c', 'local');
  assert.deepEqual(await c.updateRepo('a'), { repo: 'a', ok: false, message: 'local has no upstream' });
  git(a, 'push', '-q', '-u', 'origin', 'local');
  git(a, 'push', '-q', 'origin', '--delete', 'local');
  git(a, 'fetch', '-q', '--prune');
  assert.deepEqual(await c.updateRepo('a'), { repo: 'a', ok: false, message: 'origin/local was deleted on the remote' });
});

test('update: a branch that went its own way is not merged into: the pull is refused and the commit stays', async () => {
  const w = world();
  const a = w.clone('a');
  const other = w.clone('other');
  pushCommit({ dir: other, branch: 'main', file: 'b.txt', text: 'theirs\n' });
  write(a, 'c.txt', 'mine\n');
  git(a, 'add', '.');
  git(a, 'commit', '-qm', 'mine');
  const mine = git(a, 'rev-parse', 'HEAD');
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  const out = await c.updateRepo('a');

  assert.equal(out.ok, false);
  assert.equal(git(a, 'rev-parse', 'HEAD'), mine);
});

test('fetch all: each repository fetched, a failing one reported by name without stopping the others', async () => {
  const w = world();
  w.clone('a');
  const b = w.clone('b');
  git(b, 'remote', 'set-url', 'origin', path.join(w.root, 'no-such-origin.git'));
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  const out = await c.fetchAll();

  assert.deepEqual(out.map((o) => [o.repo, o.ok]), [['a', true], ['b', false]]);
  assert.equal(out[0]!.message, 'fetched');
  assert.match(out[1]!.message, /no-such-origin/);
});

test('default branch: origin/HEAD first, else a local main or master; none known, update main leaves the repository', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'remote', 'set-head', 'origin', '--delete');
  git(a, 'branch', '-m', 'main', 'master');
  const b = w.clone('b');
  git(b, 'remote', 'set-head', 'origin', '--delete');
  git(b, 'branch', '-m', 'main', 'trunk');
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  assert.deepEqual((await c.list()).map((r) => [r.name, r.defaultBranch]), [['a', 'master'], ['b', null]]);
  const out = await c.updateMain();
  assert.deepEqual(out.find((o) => o.repo === 'b'), { repo: 'b', ok: false, message: 'no default branch known' });
  assert.deepEqual(await c.cleanCandidates(), [], 'nothing is cleaned against a default branch nobody knows');
});

test('checkouts: a folder git cannot read is listed with why, and left out of actions on many', async () => {
  const w = world();
  w.clone('a');
  fs.mkdirSync(path.join(w.root, 'broken'));
  fs.writeFileSync(path.join(w.root, 'broken', '.git'), 'gitdir: /nowhere\n');
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  const repos = await c.list();

  const broken = repos.find((r) => r.name === 'broken')!;
  assert.ok(broken.error, 'it says why');
  assert.equal(broken.branch, null);
  assert.deepEqual((await c.fetchAll()).map((o) => o.repo), ['a']);
});

test('checkouts: a branch list git cannot read is an error with the repository named', async () => {
  const w = world();
  w.clone('a');
  const real = processRunner();
  const c = new Checkouts({ root: w.root, runner: { run: (cmd, args, o) => (args[0] === 'for-each-ref' ? Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object', timedOut: false }) : real.run(cmd, args, o)) } });
  await c.list();

  await assert.rejects(() => c.branches('a'), (e: Error & { code?: string }) => e.code === 'git_failed' && /^a: bad object/.test(e.message));
  assert.deepEqual(await c.cleanCandidates(), [], 'a repository whose branches cannot be read offers none');
});

test('checkouts: GitHub repositories by owner and name, in any case; their owners are where pull requests are searched', async () => {
  const w = world();
  const a = w.clone('a');
  const b = w.clone('b');
  const d = w.clone('d');
  git(a, 'remote', 'set-url', 'origin', 'git@github.com:Acme/API.git');
  git(b, 'remote', 'set-url', 'origin', 'https://github.com/zeta/web');
  git(d, 'remote', 'set-url', 'origin', 'git@gitlab.com:acme/other.git');
  const c = new Checkouts({ root: w.root, runner: processRunner() });

  assert.deepEqual(c.githubOwners(), [], 'nothing read yet');
  await c.ensureRead();

  assert.equal(c.localOf('acme', 'api'), 'a');
  assert.equal(c.localOf('acme', 'other'), null, 'not on GitHub');
  assert.deepEqual(c.githubOwners(), ['Acme', 'zeta']);
  assert.equal(c.path('a'), path.join(w.root, 'a'));
  assert.throws(() => c.path('nope'), { code: 'no_repo' });
  assert.throws(() => c.git('nope', ['status']), { code: 'no_repo' });
  assert.equal(c.root, w.root);
});

test('push: the current branch goes to origin as it is, once confirmed; one origin has more of is refused, never forced', async () => {
  const w = world();
  const a = w.clone('a');
  const b = w.clone('b');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  git(a, 'switch', '-q', '-c', 'feat/x');
  write(a, 'x.txt', 'x\n');
  git(a, 'add', '.');
  git(a, 'commit', '-q', '-m', 'x');
  await assert.rejects(c.pushRepo('a', false), { code: 'needs_confirmation' });
  assert.deepEqual(await c.pushRepo('a', true), { repo: 'a', ok: true, message: 'pushed feat/x' });
  assert.equal(git(a, 'rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/feat/x', 'a new branch follows its own there');

  git(b, 'fetch', '-q');
  pushCommit({ dir: b, branch: 'feat/x', file: 'theirs.txt', text: 'y\n' });
  write(a, 'x.txt', 'mine\n');
  git(a, 'commit', '-q', '-am', 'mine');
  const refused = await c.pushRepo('a', true);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /^the push was refused/);

  git(a, 'switch', '-q', '--detach');
  assert.match((await c.pushRepo('a', true)).message, /HEAD is detached/);
});

test('branches: a gone branch says how many commits are only on it; others are not counted', async () => {
  const w = world();
  const a = w.clone('a');
  git(a, 'switch', '-q', '-c', 'spike');
  git(a, 'push', '-q', '-u', 'origin', 'spike');
  write(a, 's.txt', 's\n');
  git(a, 'add', '.');
  git(a, 'commit', '-q', '-m', 's');
  git(a, 'push', '-q', 'origin', '--delete', 'spike');
  git(a, 'switch', '-q', 'main');
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  assert.deepEqual((await c.branches('a')).map((b) => [b.name, b.gone, b.unique]).sort(), [['main', false, null], ['spike', true, 1]]);
});

test('fetched: when the repository fetched longest ago was; none ever, null', async () => {
  const w = world();
  const [a, b] = [w.clone('a'), w.clone('b')];
  const c = new Checkouts({ root: w.root, runner: processRunner() });
  await c.list();
  assert.equal(await c.fetchedAt(), null);
  git(a, 'fetch', '-q');
  git(b, 'fetch', '-q');
  fs.utimesSync(path.join(b, '.git', 'FETCH_HEAD'), new Date(1000), new Date(1000));
  assert.equal(await c.fetchedAt(), new Date(1000).toISOString());
});
