import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { render as draw, type ComponentChildren } from 'preact';

import type { Branch, CleanCandidate, Repo } from '../../src/shared/api';
import { Checkouts } from '../../src/ui/checkouts';
import { asks, runStarted, toasts, type Ask, type Toast } from '../../src/ui/components';
import { branch, repo, run } from './fixtures';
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
  return fakeServer({ accounts: () => ({ accounts: [] }), checkouts: () => ({ repos, at: new Date().toISOString() }), branches: () => [], open: () => null, ...more });
}
async function shown(): Promise<void> {
  render(<Checkouts root="/work" />);
  await screen.findByText(/repositories/);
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

  assert.ok(screen.getByText('6 repositories · 2 with changes'));
  assert.ok(screen.getByText('1 staged, 2 modified, 3 untracked'));
  assert.ok(screen.getByText('2 conflicted'));
  assert.ok(screen.getByText('(deadbee)'));
  assert.ok(screen.getByText('[gone]'));
  assert.ok(screen.getByText('not a git repository'));
  assert.equal(screen.getByTitle('2 to push, 1 to pull from origin/main').textContent, '↑2 ↓1');

  fireEvent.input(screen.getByPlaceholderText(/Filter/), { target: { value: 'LOGIN' } });
  assert.deepEqual(names(), ['web']);
  fireEvent.input(screen.getByPlaceholderText(/Filter/), { target: { value: 'zzz' } });
  assert.ok(screen.getByText('Nothing matches the filter.'));
});

test('checkouts: an empty root says so; Commit is offered only where there are changes', async () => {
  serve([]);
  await shown();
  assert.ok(screen.getByText('No git repository right under /work.'));
  await unmountAll();

  serve([repo({ name: 'clean' }), repo({ name: 'dirty', changes: { staged: 0, modified: 1, untracked: 0, conflicted: 0 } })]);
  await shown();
  const rowOf = (n: string): HTMLElement => screen.getByRole('button', { name: n }).closest('tr')!;
  absent(within(rowOf('clean')).queryByRole('button', { name: 'Commit…' }));
  assert.ok(within(rowOf('dirty')).getByRole('button', { name: 'Commit…' }));
});

test('checkouts: Update fast-forwards one repository; without an upstream, or with one gone, it cannot', async () => {
  const server = serve([repo({ name: 'api' }), repo({ name: 'local', upstream: null }), repo({ name: 'gone', gone: true })], { updateRepo: (p) => ({ repo: p.repo, ok: true, message: 'up to date' }) });
  await shown();
  const update = (n: string): HTMLButtonElement => within(screen.getByRole('button', { name: n }).closest('tr')!).getByRole('button', { name: 'Update' }) as HTMLButtonElement;

  assert.equal(update('local').disabled, true);
  assert.equal(update('gone').disabled, true);
  fireEvent.click(update('api'));

  await waitFor(() => assert.deepEqual(server.of('updateRepo'), [{ repo: 'api' }]));
  await waitFor(() => assert.deepEqual(toasted.map((t) => [t.kind, t.text]), [['ok', 'api: up to date']]));
  await waitFor(() => assert.equal(server.of('checkouts').length, 2, 'read again after it'));
});

test('checkouts: Fetch all and Update main report the repositories that failed, by name', async () => {
  const server = serve([repo()], {
    fetchAll: () => [{ repo: 'api', ok: true, message: 'fetched' }, { repo: 'web', ok: false, message: 'timed out' }],
    updateMain: () => [{ repo: 'api', ok: true, message: 'ok' }],
  });
  await shown();

  fireEvent.click(screen.getByRole('button', { name: 'Fetch all' }));
  await waitFor(() => assert.equal(toasted.length, 1));
  fireEvent.click(screen.getByRole('button', { name: 'Update main' }));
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

  fireEvent.click(screen.getByRole('button', { name: 'Finder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open in the editor' }));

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
  await screen.findByText(list[0]!.name, { selector: '.name' });
  return server;
}
const rowOfBranch = (name: string): HTMLElement => screen.getByText(name, { selector: '.name' }).closest('.branch') as HTMLElement;

test('branches: the current one cannot be checked out or deleted; a merged one offers no pull request or rebase', async () => {
  await branchesOf([branch({ name: 'main', current: true, merged: true }), branch({ name: 'done', merged: true }), branch({ name: 'feat/x' })]);

  absent(within(rowOfBranch('main')).queryByRole('button', { name: 'Delete…' }));
  absent(within(rowOfBranch('main')).queryByRole('button', { name: 'Checkout' }));
  absent(within(rowOfBranch('done')).queryByRole('button', { name: 'Rebase…' }));
  assert.ok(within(rowOfBranch('done')).getByRole('button', { name: 'Delete…' }));
  assert.ok(within(rowOfBranch('feat/x')).getByRole('button', { name: /Pull request…/ }));
  assert.ok(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Rebase…' }));
});

test('branches: a repository that is not on GitHub offers no pull request', async () => {
  await branchesOf([branch({ name: 'feat/x' })], {}, repo({ remote: { host: 'gitlab.com', owner: 'a', name: 'api' } }));

  absent(within(rowOfBranch('feat/x')).queryByRole('button', { name: /Pull request…/ }));
});

test('branches: deleting asks; a branch not merged asks again, and only then goes with force', async () => {
  const server = await branchesOf([branch({ name: 'feat/x' })], {
    deleteBranch: (p) => (p.force ? { repo: 'api', ok: true, message: 'deleted feat/x' } : { repo: 'api', ok: false, message: 'not merged', unmerged: true }),
  });

  answers.push(false);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Delete…' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('deleteBranch'), [], 'cancelled: nothing deleted');
  assert.equal(said(questions[0]?.body), 'From api. Commits only on this branch would be lost.');

  answers.push(true, false);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Delete…' }));
  await waitFor(() => assert.equal(questions.length, 3));
  assert.equal(questions[2]?.title, 'feat/x is not merged');
  assert.deepEqual(server.of('deleteBranch'), [{ repo: 'api', branch: 'feat/x', force: false, confirmed: true }]);

  answers.push(true, true);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Delete…' }));
  await waitFor(() => assert.equal(server.of('deleteBranch').length, 3));
  assert.deepEqual(server.of('deleteBranch').at(-1), { repo: 'api', branch: 'feat/x', force: true, confirmed: true });
  await waitFor(() => assert.deepEqual(toasted.at(-1)?.text, 'api: deleted feat/x'));
});

test('branches: Checkout switches and the list is read again', async () => {
  const server = await branchesOf([branch({ name: 'main', current: true }), branch({ name: 'feat/x' })], { checkout: (p) => ({ repo: p.repo, ok: true, message: `on ${p.branch}` }) });

  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Checkout' }));

  await waitFor(() => assert.deepEqual(server.of('checkout'), [{ repo: 'api', branch: 'feat/x' }]));
  await waitFor(() => assert.equal(toasted.at(-1)?.text, 'api: on feat/x'));
  await waitFor(() => assert.equal(server.of('checkouts').length, 2));
});

test('branches: a rebase asks, then runs with the model and effort picked, and the runs panel follows it', async () => {
  const followed: string[] = [];
  off.push(runStarted.on((id) => followed.push(id)));
  const server = await branchesOf([branch({ name: 'feat/x' })], { rebase: () => run({ id: 'rb', kind: 'rebase' }) });

  answers.push(false);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Rebase…' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.equal(questions[0]?.title, 'Rebase feat/x onto main?');
  assert.deepEqual(server.of('rebase'), []);

  answers.push(true);
  fireEvent.click(within(rowOfBranch('feat/x')).getByRole('button', { name: 'Rebase…' }));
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

  fireEvent.click(screen.getByRole('button', { name: 'Commit…' }));
  await screen.findByText('1 changed');
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'fix: a' } });
  fireEvent.click(screen.getByRole('button', { name: /^Commit 1 file$/ }));

  await waitFor(() => assert.deepEqual(server.of('changes'), [{ repo: 'dirty' }]));
  await waitFor(() => assert.ok(server.of('checkouts').length > reads, 'read again'));
  absent(screen.queryByText('1 changed'), 'the dialog is closed');
});
