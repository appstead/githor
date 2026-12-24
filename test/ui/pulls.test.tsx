import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';

import type { Methods, PrTab, PullRequest, Scenario, Tools } from '../../src/shared/api';
import { asks, reload, runStarted, type Ask } from '../../src/ui/components';
import { Pulls } from '../../src/ui/pulls';
import type { RunsState } from '../../src/ui/runs';
import { counts, noRuns, pr, repo, run, tools } from './fixtures';
import { fakeServer, later, Refusal, type Fake, type Handlers } from './server';
import { absent, unmountAll } from './view';

type Page = Methods['pulls']['result'];
const page = (items: PullRequest[], over: Partial<Page> = {}): Page => ({ counts: { ...counts, mine: items.length }, total: items.length, items, owners: ['acme'], at: new Date().toISOString(), ...over });

let answers: boolean[];
let questions: Ask[];
let offAsk: () => void;
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  answers = [];
  questions = [];
  offAsk = asks.on((a) => {
    questions.push(a);
    a.resolve(answers.shift() ?? false);
  });
});
afterEach(async () => {
  await unmountAll();
  offAsk();
});

function serve(items: PullRequest[], more: Handlers = {}): Fake {
  return fakeServer({ accounts: () => ({ accounts: [] }), pulls: () => page(items), scenarios: () => [], checkouts: () => ({ repos: [], at: '', fetchedAt: null }), startAgent: (p) => run({ id: 'new', kind: p.kind }), prAction: () => ({ message: 'done' }), ...more });
}

let loading: boolean[];
async function shown(t: Tools = tools(), runs: RunsState = noRuns): Promise<void> {
  loading = [];
  render(<Pulls tools={t} runs={runs} onLoading={(l) => void loading.push(l)} />);
  await waitFor(() => assert.ok(document.querySelector('tbody .data, tbody .empty')));
}

const rows = (): string[] => [...document.querySelectorAll('tbody tr.data .title')].map((a) => a.textContent ?? '');

test('pulls: only the latest request is shown: a slower answer for the tab left behind changes nothing', async () => {
  const slow = { mine: later<Page>(), assigned: later<Page>() } as Partial<Record<PrTab, ReturnType<typeof later<Page>>>>;
  const server = fakeServer({ accounts: () => ({ accounts: [] }), pulls: (p) => slow[p.tab]!.promise });
  loading = [];
  render(<Pulls tools={tools()} runs={noRuns} onLoading={(l) => void loading.push(l)} />);
  await waitFor(() => assert.equal(server.of('pulls').length, 1));

  fireEvent.click(screen.getByRole('tab', { name: /Assigned to me/ }));
  await waitFor(() => assert.equal(server.of('pulls').length, 2));
  slow.assigned!.resolve(page([pr({ number: 2, title: 'assigned one' })]));
  await screen.findByText('assigned one');
  slow.mine!.resolve(page([pr({ number: 1, title: 'mine one' })]));
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(rows(), ['assigned one']);
  assert.equal(loading.at(-1), false, 'the stale answer does not leave it loading');
  assert.equal(sessionStorage.getItem('githor-tab'), 'assigned', 'the tab is kept for a reload');
});

test('pulls: a failure of the stale request is not shown either; one of the latest is', async () => {
  const slow = { mine: later<Page>(), assigned: later<Page>() } as Partial<Record<PrTab, ReturnType<typeof later<Page>>>>;
  fakeServer({ accounts: () => ({ accounts: [] }), pulls: (p) => slow[p.tab]!.promise });
  loading = [];
  render(<Pulls tools={tools()} runs={noRuns} onLoading={(l) => void loading.push(l)} />);
  fireEvent.click(screen.getByRole('tab', { name: /Assigned to me/ }));

  slow.mine!.reject(new Refusal('gh_failed', 'stale failure'));
  slow.assigned!.reject(new Refusal('gh_failed', 'gh is signed out'));

  await screen.findByText('gh is signed out');
  absent(screen.queryByText('stale failure'));
});

test('pulls: the filters narrow the list: words, repository, checks, author, labels, drafts and conflicts', async () => {
  serve([
    pr({ number: 1, title: 'Fix login', repo: 'api', author: 'alice', checks: 'failing', labels: ['bug'] }),
    pr({ number: 2, title: 'Add search', repo: 'web', author: 'bob', checks: 'passing', labels: ['feature', 'Bug'] }),
    pr({ number: 3, title: 'Draft idea', repo: 'web', author: 'carol', draft: true, checks: 'none' }),
    pr({ number: 4, title: 'Merge me', repo: 'api', author: 'alice', merge: 'conflicting', checks: 'pending' }),
  ]);
  await shown();
  const only = (): string[] => [...document.querySelectorAll('tbody tr.data .sub')].map((r) => /#(\d+)/.exec(r.textContent ?? '')?.[1] ?? '');
  const search = screen.getByPlaceholderText('Search');

  assert.deepEqual(only(), ['1', '2', '3', '4']);
  fireEvent.input(search, { target: { value: 'login' } });
  assert.deepEqual(only(), ['1']);
  fireEvent.input(search, { target: { value: '#2 bob' } });
  assert.deepEqual(only(), ['2'], 'every word must match, the number among them');
  fireEvent.input(search, { target: { value: '' } });

  fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
  const [repoSelect, checksSelect] = [screen.getByLabelText('Repository'), screen.getByLabelText('Checks')];
  fireEvent.change(repoSelect!, { target: { value: 'web' } });
  assert.deepEqual(only(), ['2', '3']);
  fireEvent.change(repoSelect!, { target: { value: '' } });
  fireEvent.change(checksSelect!, { target: { value: 'failing' } });
  assert.deepEqual(only(), ['1']);
  fireEvent.change(checksSelect!, { target: { value: 'any' } });

  fireEvent.input(screen.getByLabelText('Author'), { target: { value: 'ALI' } });
  assert.deepEqual(only(), ['1', '4']);
  fireEvent.input(screen.getByLabelText('Author'), { target: { value: '' } });
  fireEvent.input(screen.getByLabelText('Labels'), { target: { value: 'bug, feature' } });
  assert.deepEqual(only(), ['2'], 'every label asked for, in any case');
  fireEvent.input(screen.getByLabelText('Labels'), { target: { value: '' } });

  fireEvent.click(screen.getByLabelText('Include drafts'));
  assert.deepEqual(only(), ['1', '2', '4']);
  fireEvent.click(screen.getByLabelText('With conflicts'));
  assert.deepEqual(only(), ['4']);
  assert.ok(screen.getByText(/Showing 1 of 4/));

  fireEvent.input(search, { target: { value: 'nothing like it' } });
  assert.ok(screen.getByText('No pull request matches the filters.'));
  fireEvent.input(search, { target: { value: '' } });
  assert.equal(screen.getByRole('button', { name: /^Filter/ }).textContent, 'Filter2', 'how many are set');
  fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }));
  assert.deepEqual(only(), ['1', '2', '3', '4']);
});

test('pulls: none at all, a note; more than listed, how many GitHub has', async () => {
  serve([], { pulls: () => page([], { total: 0 }) });
  await shown();
  assert.ok(screen.getByText('No open pull request here.'));
  await unmountAll();

  serve([], { pulls: () => page([pr()], { total: 250 }) });
  await shown();
  assert.ok(screen.getByText(/GitHub has 250; the first 1 are listed/));
});

test('pulls: read again, it is past the cache', async () => {
  const server = serve([pr()]);
  await shown();
  reload.emit();
  await waitFor(() => assert.deepEqual(server.of('pulls').at(-1), { tab: 'mine', refresh: true }));
});

test('pulls: a row says its review, its checks and its age in words', async () => {
  serve([
    pr({ number: 1, asked: true, author: 'bob' }),
    pr({ number: 2, review: 'approved', checks: 'pending', author: 'me' }),
    pr({ number: 3, review: 'changes', checks: 'failing', failedChecks: 1, totalChecks: 9 }),
    pr({ number: 4, draft: true, checks: 'none' }),
    pr({ number: 5, checks: 'failing', failedChecks: 2, totalChecks: 9, merge: 'conflicting' }),
    pr({ number: 6, checks: 'failing', updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }),
  ]);
  await shown();
  const cells = [...document.querySelectorAll('tbody tr.data')].map((r) => [...r.querySelectorAll('td')].slice(0, 4).map((c) => c.textContent));
  assert.deepEqual(cells.map((c) => c.slice(1, 3)), [
    ['Review asked', 'Pass'],
    ['Approved', 'Running'],
    ['Changes asked', '1 of 9 fails'],
    ['Draft', 'None'],
    ['No review yet', 'Conflict2 of 9 fail'],
    ['No review yet', 'Fail'],
  ]);
  assert.match(cells[0]![0]!, /api #1 by bob/);
  assert.match(cells[1]![0]!, /api #2 by you/);
  assert.equal(cells[5]![3], '3 h');
});

const step = (n: number): string => document.querySelectorAll('tbody tr.data')[n]!.querySelector('.actions button')!.textContent ?? '';

test('pulls: the one button of a row is what it needs next, of what can be done here', async () => {
  serve([
    pr({ number: 1, asked: true }),
    pr({ number: 2, checks: 'failing', asked: true }),
    pr({ number: 3, checks: 'failing', merge: 'conflicting' }),
    pr({ number: 4, author: 'me' }),
    pr({ number: 5, review: 'changes', behind: true }),
    pr({ number: 6, review: 'approved' }),
    pr({ number: 7, draft: true }),
    pr({ number: 8, checks: 'failing', review: 'approved', fork: true }),
  ]);
  await shown();
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(step), ['Start review', 'Fix the checks', 'Resolve and push', 'Open on GitHub', 'Update branch', 'Open on GitHub', 'Open on GitHub', 'Open on GitHub']);
  await unmountAll();

  serve([pr({ asked: true, checks: 'failing', merge: 'conflicting' })]);
  await shown(tools({ claude: false }));
  assert.equal(step(0), 'Open on GitHub', 'no agent here: GitHub it is');
});

test('pulls: the button starts the agent; a branch is updated only once you say so', async () => {
  const server = serve([pr({ number: 1, asked: true }), pr({ number: 5, review: 'approved', behind: true })]);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
  await waitFor(() => assert.deepEqual(server.of('startAgent').map((s) => [s.pr.number, s.kind]), [[1, 'review']]));
  fireEvent.click(screen.getByRole('button', { name: 'Update branch' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('prAction'), []);
  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: 'Update branch' }));
  await waitFor(() => assert.deepEqual(server.of('prAction').map((p) => [p.pr.number, p.action, p.confirmed]), [[5, 'update-branch', true]]));
});

test('pulls: while an agent is at a pull request, its row says what it does and opens its card', async () => {
  serve([pr(), pr({ number: 9 })]);
  const watched: (string | null)[] = [];
  const at = (n: number): NonNullable<ReturnType<typeof run>['pr']> => ({ owner: 'acme', repo: 'api', number: n, title: '', url: '' });
  await shown(tools(), { runs: [run({ id: 'a', kind: 'fix-checks' }), run({ id: 'b', kind: 'resolve-conflict', state: 'awaiting-push', pr: at(9) })], watched: null, watch: (id) => void watched.push(id) });
  assert.deepEqual([step(0), step(1)], ['Fixing the checks', 'Waits for your push']);
  fireEvent.click(screen.getByRole('button', { name: 'Waits for your push' }));
  assert.deepEqual(watched, ['b']);
});

test('pulls: checkouts whose main is behind, with nothing in the way, are updated from under the table', async () => {
  const dirty = { staged: 0, modified: 1, untracked: 0, conflicted: 0 };
  const lists = [[repo({ name: 'pricing', behind: 3 }), repo({ name: 'dirty', behind: 1, changes: dirty }), repo({ name: 'own', behind: 1, ahead: 1 }), repo({ name: 'branch', branch: 'feat/x', behind: 2 })], [repo()]];
  const server = serve([pr()], { checkouts: () => ({ repos: lists.length > 1 ? lists.shift()! : lists[0]!, at: '', fetchedAt: null }), updateRepo: (p) => ({ repo: p.repo, ok: true, message: 'main is up to date' }) });
  await shown();
  await screen.findByText('pricing is 3 commits behind main');
  fireEvent.click(screen.getByRole('button', { name: 'Update main' }));
  await waitFor(() => assert.deepEqual(server.of('updateRepo'), [{ repo: 'pricing' }]));
  await waitFor(() => absent(screen.queryByText(/behind main/)));
  await unmountAll();

  serve([pr()], { checkouts: () => ({ repos: [repo({ name: 'a', behind: 1 }), repo({ name: 'b', behind: 1 })], at: '', fetchedAt: null }) });
  await shown();
  await screen.findByText('2 repositories are behind their default branch');
});

async function menuOf(p: PullRequest, t: Tools, scenarios: Scenario[] = []): Promise<Fake> {
  const server = serve([p], { scenarios: () => scenarios });
  await shown(t);
  if (t.claudestrator) await waitFor(() => assert.equal(server.of('scenarios').length, 1));
  fireEvent.click(screen.getByRole('button', { name: 'More for this pull request' }));
  return server;
}
const item = (name: RegExp): HTMLButtonElement => screen.getByRole('menuitem', { name }) as HTMLButtonElement;

test('menu: with neither Claude Code nor Claudestrator nothing can start, and the menu says why', async () => {
  await menuOf(pr({ checks: 'failing', merge: 'conflicting' }), tools({ claude: false }));

  assert.equal(item(/Start review/).disabled, true);
  assert.match(item(/Start review/).textContent ?? '', /Needs Claude Code or Claudestrator/);
  assert.equal(item(/Fix failed checks/).disabled, true);
  assert.equal(item(/Write description/).disabled, true);
  assert.equal(item(/Resolve merge conflict/).disabled, true);
});

test('menu: a fix or a conflict needs failing checks or conflicts, no fork, and a checkout here', async () => {
  await menuOf(pr(), tools());
  assert.equal(item(/Fix failed checks/).disabled, true);
  assert.match(item(/Fix failed checks/).textContent ?? '', /No check fails/);
  assert.match(item(/Resolve merge conflict/).textContent ?? '', /No conflicts with its base/);
  await unmountAll();

  await menuOf(pr({ checks: 'failing', merge: 'conflicting', fork: true }), tools());
  assert.equal(item(/Fix failed checks/).disabled, true);
  assert.match(item(/Fix failed checks/).textContent ?? '', /In a fork/);
  assert.equal(item(/Resolve merge conflict/).disabled, true);
  await unmountAll();

  await menuOf(pr({ checks: 'failing', merge: 'conflicting', local: null }), tools());
  assert.equal(item(/Fix failed checks/).disabled, true);
  assert.match(item(/Fix failed checks/).textContent ?? '', /No checkout of api here/);
  assert.equal(item(/Resolve merge conflict/).disabled, true);
  assert.equal(item(/Checkout locally/).disabled, true);
  await unmountAll();

  await menuOf(pr({ checks: 'failing', merge: 'conflicting' }), tools());
  assert.equal(item(/Fix failed checks/).disabled, false);
  assert.equal(item(/Resolve merge conflict/).disabled, false);
});

test('menu: Claude Code starts with the model and effort picked, and its card follows the run', async () => {
  const followed: string[] = [];
  const off = runStarted.on((id) => followed.push(id));
  const server = await menuOf(pr({ checks: 'failing' }), tools());
  const [model, effort] = within(screen.getByRole('menu')).getAllByRole('combobox');

  fireEvent.change(model!, { target: { value: 'opus' } });
  fireEvent.change(effort!, { target: { value: 'high' } });
  fireEvent.click(item(/Fix failed checks/));

  await waitFor(() => assert.equal(server.of('startAgent').length, 1));
  const started = server.of('startAgent')[0]!;
  assert.deepEqual([started.pr.owner, started.pr.repo, started.pr.number], ['acme', 'api', 7]);
  assert.deepEqual({ kind: started.kind, scenario: started.scenario, options: started.options }, { kind: 'fix-checks', scenario: null, options: { model: 'opus', effort: 'high' } });
  await waitFor(() => assert.deepEqual(followed, ['new']));
  assert.deepEqual(server.of('setPrefs').at(-1)?.prefs, { model: 'opus', effort: 'high', scenario: null, writer: { model: 'sonnet', effort: 'low' } }, 'kept by the server');
  off();
});

test("agents menu: with Claudestrator a review takes the picked scenario, and a fix githor's own when it is listed", async () => {
  const scenarios = [
    { id: 'githor-fix-checks', label: 'Fix', description: '' },
    { id: 'pr-review', label: 'PR review', description: '' },
    { id: 'ccpr', label: 'Deep review', description: '' },
  ];
  const engine = tools({ claude: false, claudestrator: { command: 'claudestrator', workspace: null } });
  const server = await menuOf(pr({ checks: 'failing', local: null }), engine, scenarios);

  assert.match(item(/Start review/).textContent ?? '', /Claudestrator: PR review/, 'pr-review when none is picked');
  const picker = within(screen.getByRole('menu')).getAllByRole('combobox')[0] as HTMLSelectElement;
  assert.deepEqual([...picker.options].map((o) => o.value), ['pr-review', 'ccpr'], "githor's fix is no review");
  fireEvent.change(picker, { target: { value: 'ccpr' } });
  fireEvent.click(item(/Start review/));
  await waitFor(() => assert.equal(server.of('startAgent')[0]?.scenario, 'ccpr'));

  fireEvent.click(screen.getByRole('button', { name: 'More for this pull request' }));
  assert.equal(item(/Fix failed checks/).disabled, false, 'Claudestrator needs no checkout here');
  fireEvent.click(item(/Fix failed checks/));
  await waitFor(() => assert.equal(server.of('startAgent')[1]?.scenario, 'githor-fix-checks'));
});

test('menu: Claudestrator with no scenario for pull requests cannot review', async () => {
  await menuOf(pr(), tools({ claudestrator: { command: 'claudestrator', workspace: null } }), []);

  assert.equal(item(/Start review/).disabled, true);
  assert.match(item(/Start review/).textContent ?? '', /no scenario for pull requests/);
});

test('git actions: what changes the pull request on GitHub asks first and says it was confirmed; a checkout does not ask', async () => {
  const server = await menuOf(pr({ checks: 'failing', draft: true }), tools());

  answers.push(false);
  fireEvent.click(item(/Update branch/));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.equal(questions[0]?.title, 'Merge main into feat/things on GitHub?');
  assert.deepEqual(server.of('prAction'), []);

  for (const [name, action] of [[/Update branch/, 'update-branch'], [/Re-run failed checks/, 'rerun-failed'], [/Ready for review/, 'ready']] as const) {
    fireEvent.click(screen.getByRole('button', { name: 'More for this pull request' }));
    answers.push(true);
    fireEvent.click(item(name));
    await waitFor(() => assert.equal(server.of('prAction').at(-1)?.action, action));
    assert.equal(server.of('prAction').at(-1)?.confirmed, true);
  }

  const asked = questions.length;
  fireEvent.click(screen.getByRole('button', { name: 'More for this pull request' }));
  fireEvent.click(item(/Checkout locally/));
  await waitFor(() => assert.equal(server.of('prAction').at(-1)?.action, 'checkout'));
  assert.equal(server.of('prAction').at(-1)?.confirmed, false);
  assert.equal(questions.length, asked);
});

test('git actions: a pull request that is not a draft can become one', async () => {
  const server = await menuOf(pr(), tools());
  answers.push(true);

  fireEvent.click(item(/Convert to draft/));

  await waitFor(() => assert.deepEqual(server.of('prAction').map((p) => [p.action, p.confirmed]), [['draft', true]]));
});
