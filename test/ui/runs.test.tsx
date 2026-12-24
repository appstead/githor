import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/preact';

import type { Run } from '../../src/shared/api';
import { asks, runStarted, toasts, type Ask, type Toast } from '../../src/ui/components';
import { Runs, useRuns } from '../../src/ui/runs';
import { rebaseRun, run } from './fixtures';
import { fakeServer, type Fake } from './server';
import { holdTimers } from './timers';
import { absent, setVisible, unmountAll } from './view';

let timers: ReturnType<typeof holdTimers>;
let answers: boolean[];
let questions: Ask[];
let offAsk: () => void;
let shown: Toast[];
let offToast: () => void;

beforeEach(() => {
  setVisible(true);
  timers = holdTimers({ timeouts: [2000, 15_000], intervals: [1000] });
  answers = [];
  questions = [];
  // The App shows each question; here the test answers it.
  offAsk = asks.on((a) => {
    questions.push(a);
    a.resolve(answers.shift() ?? false);
  });
  shown = [];
  offToast = toasts.on((t) => shown.push(t));
});
afterEach(async () => {
  await unmountAll();
  timers.restore();
  offAsk();
  offToast();
});

function Page() {
  return <Runs {...useRuns()} />;
}
const serve = (runs: Run[]): Fake => fakeServer({ runs: () => runs, runLog: () => ({ text: '', next: 0 }) });
const runsCalls = (s: Fake): number => s.of('runs').length;

test('runs: while one works or waits for its push they are read every 2 s; otherwise every 15 s', async () => {
  const list = [run({ state: 'running' })];
  const server = serve(list);
  render(<Page />);
  await waitFor(() => assert.equal(timers.pending(2000).length, 1));
  assert.equal(timers.pending(15_000).length, 0);

  list[0] = run({ state: 'awaiting-push' });
  timers.fire(2000);
  await waitFor(() => assert.equal(runsCalls(server), 2));
  await waitFor(() => assert.equal(timers.pending(2000).length, 1, 'the next read is set once the last one ended'));
  assert.equal(timers.pending(15_000).length, 0);

  list[0] = run({ state: 'done' });
  timers.fire(2000);
  await waitFor(() => assert.equal(runsCalls(server), 3));
  await waitFor(() => assert.equal(timers.pending(15_000).length, 1));
});

test('runs: a hidden tab reads nothing; shown again, it reads at once', async () => {
  setVisible(false);
  const server = serve([run({ state: 'running' })]);
  render(<Page />);
  await waitFor(() => assert.equal(timers.pending(15_000).length, 1, 'a hidden tab waits the long way'));
  timers.fire(15_000);
  await waitFor(() => assert.equal(timers.pending(15_000).length, 1));

  assert.equal(runsCalls(server), 0);
  setVisible(true);
  await waitFor(() => assert.equal(runsCalls(server), 1));
  await screen.findByText('Fixing the checks of api #7');
});

test('runs: gone from the page, it reads no more', async () => {
  const server = serve([run({ state: 'running' })]);
  const view = render(<Page />);
  await waitFor(() => assert.equal(timers.pending(2000).length, 1));
  view.unmount();

  await waitFor(() => assert.equal(timers.pending(2000).length, 0, 'its timer is cleared'));
  setVisible(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(runsCalls(server), 1);
});

test('runs: none, nothing; some, a card each: what waits for your push first, the finished ones behind their number', async () => {
  serve([]);
  const empty = render(<Page />);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(empty.container.innerHTML, '');
  await unmountAll();

  serve([run({ id: 'a', state: 'running' }), run({ id: 'b', kind: 'resolve-conflict', state: 'awaiting-push' }), rebaseRun({ id: 'c', state: 'failed' }), run({ id: 'd', kind: 'review', state: 'stopped' }), run({ id: 'e', state: 'done' })]);
  render(<Page />);
  await screen.findByText('Resolved the conflicts on api #7');
  const titles = (): string[] => [...document.querySelectorAll('.run b')].map((b) => b.textContent ?? '');
  assert.deepEqual(titles(), ['Resolved the conflicts on api #7', 'Fixing the checks of api #7']);
  assert.match(document.querySelectorAll('.run .grow > span')[1]!.textContent ?? '', /In a worktree of its own; it pushes when you confirm/);

  fireEvent.click(screen.getByRole('button', { name: '3 finished runs' }));
  assert.deepEqual(titles().slice(2), ['Rebase of feat/x in api: failed', 'Review of api #7: stopped', 'Checks of api #7: done']);
});

async function opened(list: Run[]): Promise<Fake> {
  const server = fakeServer({ runs: () => list, runLog: () => ({ text: '', next: 0 }), pushRun: (p) => ({ ...list.find((r) => r.id === p.id)!, state: 'done', status: 'pushed' }), stopRun: () => null, dismissRun: () => null });
  render(<Page />);
  await waitFor(() => assert.ok(document.querySelector('.run, .runs-ended')));
  return server;
}

test('runs: a rebase pushes only after you confirm a forced push, and the push says it is confirmed', async () => {
  const server = await opened([rebaseRun({ id: 'rb', state: 'awaiting-push', force: true, pending: ' a.txt | 1 +' })]);

  answers.push(false);
  fireEvent.click(screen.getByRole('button', { name: 'Force-push…' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.equal(questions[0]?.title, 'Replace feat/x on origin?');
  assert.equal(questions[0]?.danger, true);
  assert.deepEqual(server.of('pushRun'), [], 'cancelled: nothing pushed');

  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: 'Force-push…' }));
  await waitFor(() => assert.deepEqual(server.of('pushRun'), [{ id: 'rb', confirmed: true }]));
  await waitFor(() => assert.deepEqual(shown.map((t) => [t.kind, t.text]), [['ok', 'feat/x in api: pushed']]));
});

test('runs: a fix is pushed after a plain confirmation', async () => {
  const server = await opened([run({ id: 'f', state: 'awaiting-push' })]);

  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: 'Push…' }));

  await waitFor(() => assert.deepEqual(server.of('pushRun'), [{ id: 'f', confirmed: true }]));
  assert.equal(questions[0]?.title, 'Push to api #7?');
  assert.equal(questions[0]?.danger, undefined);
});

test('runs: Stop stops a running one; dismissing a commit not pushed asks first, a finished one does not', async () => {
  const server = await opened([run({ id: 'w', state: 'running' }), run({ id: 'p', state: 'awaiting-push' }), run({ id: 'd', state: 'done' })]);

  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await waitFor(() => assert.deepEqual(server.of('stopRun'), [{ id: 'w' }]));

  fireEvent.click(screen.getByRole('button', { name: '1 finished run' }));
  const [toPush, done] = screen.getAllByRole('button', { name: 'Dismiss' });
  answers.push(false);
  fireEvent.click(toPush!);
  await waitFor(() => assert.equal(questions.length, 1));
  assert.equal(questions[0]?.title, 'Discard this change?');
  fireEvent.click(done!);
  await waitFor(() => assert.deepEqual(server.of('dismissRun'), [{ id: 'd' }]));
  assert.equal(questions.length, 1, 'a finished run goes without a question');
});

test('runs: the log of a running one is read from where it stopped, and only Claude Code runs have one', async () => {
  const parts = [{ text: 'one\n', next: 4 }, { text: 'two\n', next: 8 }];
  const server = fakeServer({ runs: () => [run({ id: 'w', state: 'running' }), run({ id: 'c', engine: 'claudestrator', taskId: 't-1' })], runLog: () => parts.shift() ?? { text: '', next: 8 } });
  render(<Page />);
  await screen.findByRole('button', { name: 'Watch' });

  assert.equal(document.querySelectorAll('.run').length, 2 + document.querySelectorAll('.way .run').length);
  absent(screen.queryByRole('button', { name: 'Open the task' }), 'a task opens only inside Claudestrator');
  fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
  await screen.findByText('one');
  timers.fire(1000);

  await waitFor(() => assert.equal(document.querySelector('pre.log')?.textContent, 'one\ntwo\n'));
  assert.deepEqual(server.of('runLog'), [{ id: 'w', from: 0 }, { id: 'w', from: 4 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Hide the log' }));
  absent(document.querySelector('pre.log'));
});

test('runs: a run just started opens its card and its log', async () => {
  fakeServer({ runs: () => [run({ id: 'new', state: 'running' })], runLog: () => ({ text: 'starting\n', next: 9 }) });
  render(<Page />);
  await screen.findByText('Fixing the checks of api #7');

  runStarted.emit('new');

  await screen.findByText('starting');
  assert.ok(screen.getByRole('button', { name: 'Hide the log' }));
});
