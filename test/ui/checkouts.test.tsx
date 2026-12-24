import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { render as draw, type ComponentChildren } from 'preact';

import type { Branch, CleanCandidate, Repo } from '../../src/shared/api';
import { Checkouts } from '../../src/ui/checkouts';
import { asks, runStarted, toasts, type Ask, type Toast } from '../../src/ui/components';
import { branch, noRuns, repo, run } from './fixtures';
import { fakeServer, type Fake, type Handlers } from './server';
import { absent, setVisible, unmountAll } from './view';

let answers: boolean[];
let questions: Ask[];
let toasted: Toast[];
let off: (() => void)[];
beforeEach(() => {
  setVisible(true);
  localStorage.clear();
  answers = [];
  questions = [];
  toasted = [];
  off = [
    asks.on((a) => {
      questions.push(a);
      a.resolve(answers.shift() ?? false);
    }),
    toasts.on((t) => toasted.push(t)),
  ];
});
afterEach(async () => {
  await unmountAll();
  off.forEach((f) => f());
});

function serve(repos: Repo[], more: Handlers = {}): Fake {
  return fakeServer({ accounts: () => ({ accounts: [] }), checkouts: () => ({ repos, at: new Date().toISOString(), fetchedAt: null }), branches: () => [], open: () => null, ...more });
}
async function shown(): Promise<void> {
  render(<Checkouts root="/work" runs={noRuns} onLoading={() => undefined} />);
  await screen.findByText(/^\/work · /);
}
/** What a question says, as the dialog would show it. */
function said(body: ComponentChildren): string {
  const box = document.createElement('div');
  draw(<>{body}</>, box);
  return box.textContent ?? '';
}
const names = (): string[] => [...document.querySelectorAll('tbody tr.data .fold')].map((b) => b.textContent ?? '');

test('checkouts: each repository with its branch, sync and changes; the filter matches name or branch', async () => {
  serve([
    repo({ name: 'api', branch: 'main', ahead: 2, behind: 1 }),
    repo({ name: 'web', branch: 'feat/login', changes: { staged: 1, modified: 2, untracked: 3, conflicted: 0 } }),
    repo({ name: 'old', branch: null, head: 'deadbee', upstream: null }),
    repo({ name: 'gone', gone: true }),
    repo({ name: 'broken', error: 'not a git repository' }),
    repo({ name: 'mid', changes: { staged: 0, modified: 0, untracked: 0, conflicted: 2 } }),
  ]);
  await shown();

  assert.ok(screen.getByText('/work · 6 repositories, 2 with changes'));
  assert.ok(screen.getByText('1 staged, 2 modified, 3 untracked'));
  assert.ok(screen.getByText('2 conflicted'));
  assert.ok(screen.getByText('(deadbee)'));
  assert.ok(screen.getByText('No branch there'));
  assert.ok(screen.getByText('not a git repository'));
  assert.equal(screen.getByTitle('2 to push, 1 to pull from origin/main').textContent, '↑ 2 ↓ 1');

  fireEvent.input(screen.getByPlaceholderText('Find a repository'), { target: { value: 'LOGIN' } });
  assert.deepEqual(names(), ['web']);
  fireEvent.input(screen.getByPlaceholderText('Find a repository'), { target: { value: 'zzz' } });
  assert.ok(screen.getByText('Nothing matches the filter.'));
});

test('checkouts: an empty root says so; Commit is offered only where there are changes', async () => {
  serve([]);
  await shown();
  assert.ok(screen.getByText('No git repository right under /work.'));
  await unmountAll();

  serve([repo({ name: 'clean' }), repo({ name: 'dirty', changes: { staged: 0, modified: 1, untracked: 0, conflicted: 0 } })]);
  await shown();
  absent(within(rowOf('clean')).queryByRole('button', { name: 'Commit' }));
  assert.ok(within(rowOf('dirty')).getByRole('button', { name: 'Commit' }));
});

const rowOf = (n: string): HTMLElement => screen.getByRole('button', { name: n }).closest('tr')!;
const openMenu = (row: HTMLElement): HTMLElement => {
  if (!within(row).queryByRole('menu')) fireEvent.click(within(row).getByRole('button', { name: /^More for / }));
  return within(row).getByRole('menu');
};
const pick = (row: HTMLElement, name: RegExp): void => void fireEvent.click(within(openMenu(row)).getByRole('menuitem', { name }));

test('checkouts: a row offers what its repository needs: commit, push, pull, or nothing', async () => {
  const dirty = { staged: 1, modified: 0, untracked: 0, conflicted: 0 };
  serve([
    repo({ name: 'both', ahead: 2, changes: dirty }),
    repo({ name: 'behind', behind: 3 }),
    repo({ name: 'one', behind: 1 }),
    repo({ name: 'clean' }),
    repo({ name: 'fresh', branch: 'feat/x', upstream: null }),
    repo({ name: 'apart', ahead: 1, behind: 1 }),
    repo({ name: 'gone', branch: 'feat/y', gone: true }),
    repo({ name: 'broken', error: 'not a git repository' }),
    repo({ name: 'alone', branch: 'feat/z', upstream: null, remote: null }),
  ]);
  await shown();
  const offers = (n: string): string[] => [...rowOf(n).querySelectorAll('.actions > .row > button, .actions .state')].map((b) => b.textContent ?? '');
  assert.deepEqual(['both', 'behind', 'one', 'clean', 'fresh', 'apart', 'gone', 'broken', 'alone'].map(offers), [['Commit', 'Push'], ['Pull 3 commits'], ['Pull 1 commit'], ['Up to date'], ['Push'], ['Diverged'], [], [], []]);
});

test('checkouts: a pull fast-forwards one repository and reads it again; without an upstream, or with one gone, there is none', async () => {
  const server = serve([repo({ name: 'api', behind: 1 }), repo({ name: 'local', upstream: null }), repo({ name: 'gone', gone: true })], { updateRepo: (p) => ({ repo: p.repo, ok: true, message: 'up to date' }) });
  await shown();
  for (const n of ['local', 'gone']) assert.equal((within(openMenu(rowOf(n))).getByRole('menuitem', { name: /^Update/ }) as HTMLButtonElement).disabled, true);
  fireEvent.click(screen.getByRole('button', { name: 'Pull 1 commit' }));

  await waitFor(() => assert.deepEqual(server.of('updateRepo'), [{ repo: 'api' }]));
  await waitFor(() => assert.deepEqual(toasted.map((t) => [t.kind, t.text]), [['ok', 'api: up to date']]));
  await waitFor(() => assert.equal(server.of('checkouts').length, 2, 'read again after it'));
});

test('checkouts: a push asks first, naming what goes out', async () => {
  const server = serve([repo({ name: 'api', branch: 'feat/x', upstream: 'origin/feat/x', ahead: 2 })], { pushRepo: (p) => ({ repo: p.repo, ok: true, message: 'pushed feat/x' }) });
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Push' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual([questions[0]?.title, said(questions[0]?.body)], ['Push feat/x to origin?', 'From api: 2 commits of feat/x. It is never forced.']);
  assert.deepEqual(server.of('pushRepo'), []);
  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: 'Push' }));
  await waitFor(() => assert.deepEqual(server.of('pushRepo'), [{ repo: 'api', confirmed: true }]));
  await waitFor(() => assert.equal(toasted.at(-1)?.text, 'api: pushed feat/x'));
});

test('checkouts: when they were fetched is said', async () => {
  serve([repo()], { checkouts: () => ({ repos: [repo()], at: '', fetchedAt: new Date(Date.now() - 125_000).toISOString() }) });
  await shown();
  assert.ok(screen.getByText('Fetched 2 min ago'));
  await unmountAll();
  serve([repo()]);
  await shown();
  assert.ok(screen.getByText('Not fetched yet'));
});

test('checkouts: Fetch all and Update every main report the repositories that failed, by name', async () => {
  const server = serve([repo()], {
    fetchAll: () => [{ repo: 'api', ok: true, message: 'fetched' }, { repo: 'web', ok: false, message: 'timed out' }],
    updateMain: () => [{ repo: 'api', ok: true, message: 'ok' }],
  });
  await shown();

  fireEvent.click(screen.getByRole('button', { name: 'Fetch all' }));
  await waitFor(() => assert.equal(toasted.length, 1));
  fireEvent.click(screen.getByRole('button', { name: 'Update every main' }));
  await waitFor(() => assert.equal(toasted.length, 2));

  assert.deepEqual(toasted.map((t) => [t.kind, t.text, t.details]), [['bad', 'Fetched: 1 of 2 failed', ['web: timed out']], ['ok', 'Updated default branches: 1 repository', undefined]]);
  assert.equal(server.of('fetchAll').length, 1);
});

test('checkouts: shown again after a while, they are read again', async () => {
  const server = serve([repo()]);
  await shown();

  setVisible(false);
  setVisible(true);

  await waitFor(() => assert.equal(server.of('checkouts').length, 2));
});

test('checkouts: Finder, Terminal and the editor open the repository', async () => {
  const server = serve([repo()]);
  await shown();

  pick(rowOf('api'), /Finder/);
  pick(rowOf('api'), /terminal/);
  pick(rowOf('api'), /editor/);

  await waitFor(() => assert.deepEqual(server.of('open').map((p) => p.app), ['finder', 'terminal', 'editor']));
});

function clean(items: CleanCandidate[]): Fake {
  return serve([repo()], { cleanCandidates: () => items, cleanBranches: (p) => p.items.map((i) => ({ repo: i.repo, ok: true, message: `deleted ${i.branch}` })) });
}
async function cleanDialog(): Promise<HTMLElement> {
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Clean merged branches' }));
  return screen.findByRole('dialog', { name: 'Clean merged branches' });
}
const ticked = (d: HTMLElement): string[] => within(d).getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).checked).map((c) => c.closest('label')!.querySelector('.mono')!.textContent ?? '');

test('clean: merged branches and gone ones with nothing of their own are ticked; one that would lose commits, or may, is not', async () => {
  clean([
    { repo: 'api', branch: 'merged-one', why: 'merged', unique: 0 },
    { repo: 'api', branch: 'gone-empty', why: 'gone', unique: 0 },
    { repo: 'api', branch: 'gone-work', why: 'gone', unique: 2 },
    { repo: 'web', branch: 'gone-one', why: 'gone', unique: 1 },
    { repo: 'web', branch: 'gone-unknown', why: 'gone', unique: null },
  ]);
  const d = await cleanDialog();

  assert.deepEqual(ticked(d), ['merged-one', 'gone-empty']);
  assert.ok(within(d).getByText('nothing only here'));
  assert.ok(within(d).getByText('2 commits only here'));
  assert.ok(within(d).getByText('1 commit only here'));
  assert.ok(within(d).getByText('its own commits: unknown'));
  assert.ok(within(d).getByRole('button', { name: 'Delete 2' }));
});

test('clean: only the ticked branches are sent, confirmed, and the outcome is reported', async () => {
  const server = clean([
    { repo: 'api', branch: 'merged-one', why: 'merged', unique: 0 },
    { repo: 'api', branch: 'gone-work', why: 'gone', unique: 2 },
  ]);
  const d = await cleanDialog();

  fireEvent.click(within(d).getAllByRole('checkbox')[0]!);
  fireEvent.click(within(d).getAllByRole('checkbox')[1]!);
  fireEvent.click(within(d).getByRole('button', { name: 'Delete 1' }));

  await waitFor(() => assert.deepEqual(server.of('cleanBranches'), [{ items: [{ repo: 'api', branch: 'gone-work', why: 'gone', unique: 2 }], confirmed: true }]));
  await waitFor(() => absent(screen.queryByRole('dialog'), 'the dialog'));
  assert.deepEqual(toasted.map((t) => t.text), ['Deleted branches: 1 repository']);
});

test('clean: nothing to clean says so, and nothing can be deleted', async () => {
  clean([]);
  const d = await cleanDialog();

  assert.ok(within(d).getByText('No branch is merged or gone: nothing to clean.'));
  assert.equal((within(d).getByRole('button', { name: 'Delete 0' }) as HTMLButtonElement).disabled, true);
  fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
  absent(screen.queryByRole('dialog'));
});

async function branchesOf(list: Branch[], more: Handlers = {}, r: Repo = repo()): Promise<Fake> {
  const server = serve([r], { branches: () => list, ...more });
  await shown();
  fireEvent.click(screen.getByRole('button', { name: r.name }));
  await screen.findByText(list[0]!.name, { selector: '.branch-name .mono' });
  return server;
}
const rowOfBranch = (name: string): HTMLElement => screen.getByText(name, { selector: '.branch-name .mono' }).closest('.branch') as HTMLElement;

const offered = (name: string): string[] => [...rowOfBranch(name).querySelectorAll('.actions > .row > button')].map((b) => b.textContent ?? '');

test('branches: each says what it is, and offers what it is for: a merged or gone one to leave or delete, another to open or rebase', async () => {
  await branchesOf([
    branch({ name: 'feat/now', current: true, ahead: 2 }),
    branch({ name: 'feat/x' }),
    branch({ name: 'done', merged: true }),
    branch({ name: 'spike', gone: true, unique: 4 }),
    branch({ name: 'squashed', gone: true, unique: 0 }),
    branch({ name: 'main', merged: true }),
    branch({ name: 'feat/guest', task: { id: 'SHOP-131', title: 'Guest checkout' } }),
  ]);
  assert.deepEqual(['feat/now', 'feat/x', 'done', 'spike', 'main'].map(offered), [['Open a pull request', 'Rebase'], ['Open a pull request', 'Rebase'], ['Switch to it', 'Delete'], ['Switch to it', 'Delete'], ['Switch to it', 'Delete']]);
  const badges = (n: string): string[] => [...rowOfBranch(n).querySelectorAll('.badge')].map((b) => b.textContent ?? '');
  assert.deepEqual(['feat/now', 'done', 'spike', 'feat/guest'].map(badges), [['Here now'], ['Merged'], ['Gone from GitHub'], ['Task SHOP-131']]);
  assert.ok(within(rowOfBranch('spike')).getByText('4 commits only here'));
  assert.ok(within(rowOfBranch('squashed')).getByText('Nothing only here'));
  assert.equal(offered('feat/guest')[0], 'Open a pull request', 'a task opens only inside Claudestrator');

  const menu = openMenu(rowOfBranch('feat/now'));
  for (const name of [/^Switch to it/, /^Delete/]) assert.equal((within(menu).getByRole('menuitem', { name }) as HTMLButtonElement).disabled, true, 'you are on it');
});

test('branches: a repository that is not on GitHub offers no pull request', async () => {
  await branchesOf([branch({ name: 'feat/x' })], {}, repo({ remote: { host: 'gitlab.com', owner: 'a', name: 'api' } }));

  assert.deepEqual(offered('feat/x'), ['Rebase']);
  absent(within(openMenu(rowOfBranch('feat/x'))).queryByRole('menuitem', { name: /pull request/ }));
});

test('branches: what deleting a gone branch loses is said before it goes', async () => {
  await branchesOf([branch({ name: 'spike', gone: true, unique: 4 }), branch({ name: 'squashed', gone: true, unique: 0 }), branch({ name: 'unknown', gone: true })]);
  for (const n of ['spike', 'squashed', 'unknown']) fireEvent.click(within(rowOfBranch(n)).getByRole('button', { name: 'Delete' }));
  await waitFor(() => assert.equal(questions.length, 3));
  assert.deepEqual(questions.map((q) => said(q.body)), ['From api. It is gone from GitHub; 4 commits only on this branch would be lost.', 'From api. It is gone from GitHub, and its changes are all in the default branch.', 'From api. It is gone from GitHub; commits only on this branch would be lost.']);
});

test('branches: deleting asks; a branch not merged asks again, and only then goes with force', async () => {
  const server = await branchesOf([branch({ name: 'feat/x' })], {
    deleteBranch: (p) => (p.force ? { repo: 'api', ok: true, message: 'deleted feat/x' } : { repo: 'api', ok: false, message: 'not merged', unmerged: true }),
  });

  answers.push(false);
  pick(rowOfBranch('feat/x'), /^Delete/);
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('deleteBranch'), [], 'cancelled: nothing deleted');
  assert.equal(said(questions[0]?.body), 'From api. Commits only on this branch would be lost.');

  answers.push(true, false);
  pick(rowOfBranch('feat/x'), /^Delete/);
  await waitFor(() => assert.equal(questions.length, 3));
  assert.equal(questions[2]?.title, 'feat/x is not merged');
  assert.deepEqual(server.of('deleteBranch'), [{ repo: 'api', branch: 'feat/x', force: false, confirmed: true }]);

  answers.push(true, true);
  pick(rowOfBranch('feat/x'), /^Delete/);
  await waitFor(() => assert.equal(server.of('deleteBranch').length, 3));
  assert.deepEqual(server.of('deleteBranch').at(-1), { repo: 'api', branch: 'feat/x', force: true, confirmed: true });
  await waitFor(() => assert.deepEqual(toasted.at(-1)?.text, 'api: deleted feat/x'));
});

test('branches: Switch to it checks it out and the list is read again', async () => {
  const server = await branchesOf([branch({ name: 'main', current: true }), branch({ name: 'feat/x' })], { checkout: (p) => ({ repo: p.repo, ok: true, message: `on ${p.branch}` }) });

  pick(rowOfBranch('feat/x'), /^Switch to it/);

  await waitFor(() => assert.deepEqual(server.of('checkout'), [{ repo: 'api', branch: 'feat/x' }]));
  await waitFor(() => assert.equal(toasted.at(-1)?.text, 'api: on feat/x'));
  await waitFor(() => assert.equal(server.of('checkouts').length, 2));
});

test('branches: a rebase asks, then runs with the model and effort picked, and its card follows it', async () => {
  const followed: string[] = [];
  off.push(runStarted.on((id) => followed.push(id)));
  const server = await branchesOf([branch({ name: 'feat/x' })], { rebase: () => run({ id: 'rb', kind: 'rebase' }) });

  answers.push(false);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Rebase' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.equal(questions[0]?.title, 'Rebase feat/x onto main?');
  assert.deepEqual(server.of('rebase'), []);

  answers.push(true);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Rebase' }));
  await waitFor(() => assert.equal(server.of('rebase').length, 1));
  assert.deepEqual(server.of('rebase')[0], { repo: 'api', branch: 'feat/x', options: { model: 'sonnet', effort: 'medium' } });
  await waitFor(() => assert.deepEqual(followed, ['rb']));
});

test('checkouts: Commit opens the dialog for that repository; once committed, the list is read again', async () => {
  const server = serve([repo({ name: 'dirty', changes: { staged: 0, modified: 1, untracked: 0, conflicted: 0 } })], {
    changes: () => [{ path: 'a.ts', kind: 'modified', staged: false, unstaged: true, adds: 1, dels: 0 }],
    commit: (p) => ({ repo: p.repo, ok: true, message: 'committed' }),
  });
  await shown();
  const reads = server.of('checkouts').length;

  fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
  await screen.findByText('1 changed');
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'fix: a' } });
  fireEvent.click(screen.getByRole('button', { name: /^Commit 1 file$/ }));

  await waitFor(() => assert.deepEqual(server.of('changes'), [{ repo: 'dirty' }]));
  await waitFor(() => assert.ok(server.of('checkouts').length > reads, 'read again'));
  absent(screen.queryByText('1 changed'), 'the dialog is closed');
});
