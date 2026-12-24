import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fireEvent, screen, waitFor, within } from '@testing-library/preact';

import { confirm, toast } from '../../src/ui/components';
import { counts, pr, repo, tools } from './fixtures';
import { fakeServer } from './server';
import { holdTimers } from './timers';
import { absent, painted } from './view';

// The page on its own (no ?embed=1), as main.tsx draws it when it loads.
const server = fakeServer({
  overview: () => ({ root: '/work', version: '0.1.0', tools: tools({ claude: false, claudestrator: { command: 'claudestrator', workspace: '/ws' } }), prefs: null }),
  accounts: () => ({ accounts: [] }),
  pulls: () => ({ counts, total: 1, items: [pr()], owners: ['acme'], at: new Date().toISOString() }),
  scenarios: () => [],
  runs: () => [],
  checkouts: () => ({ repos: [repo()], at: new Date().toISOString(), fetchedAt: null }),
});
const posted: unknown[] = [];
window.parent.postMessage = ((message: unknown) => void posted.push(message)) as typeof window.postMessage;
await import('../../src/ui/main');
await screen.findByText('Add things');

test('app: what githor found on this machine is shown, each with why it matters', () => {
  const pill = document.querySelector('.status-pill') as HTMLElement;

  assert.deepEqual([...pill.querySelectorAll('[title]')].map((e) => [e.textContent, e.getAttribute('title'), e.querySelector('.dot')?.className]), [
    ['git', 'git found', 'dot ok'],
    ['Claude Code', 'claude not found: agents need it or Claudestrator', 'dot warn'],
    ['Claudestrator', 'claudestrator · /ws', 'dot ok'],
  ]);
  assert.equal(document.title, 'Pull requests · githor');
});

test('app: the tab picked is the title, and is kept for a reload', async () => {
  fireEvent.click(screen.getByRole('tab', { name: 'Checkouts' }));

  await screen.findByText('/work · 1 repository');
  assert.equal(document.title, 'Checkouts · githor');
  assert.equal(sessionStorage.getItem('githor-page'), 'checkouts');
  fireEvent.click(screen.getByRole('tab', { name: 'Pull requests' }));
  await screen.findByText('Add things');
  assert.equal(sessionStorage.getItem('githor-page'), 'pulls');
});

test('app: / goes to the search, unless you are typing in a field', () => {
  const search = document.querySelector<HTMLInputElement>('[data-search]')!;
  fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
  const author = screen.getByLabelText('Author');

  author.focus();
  fireEvent.keyDown(author, { key: '/' });
  assert.equal(document.activeElement === author, true);
  fireEvent.keyDown(document.body, { key: '/' });
  assert.equal(document.activeElement === search, true);
});

test('app: r reads the page again past the cache, as the button does; not while you type, nor with a shortcut or over a dialog', async () => {
  const before = server.of('pulls').length;
  fireEvent.keyDown(document.querySelector('[data-search]')!, { key: 'r' });
  fireEvent.keyDown(document.body, { key: 'r', metaKey: true });
  assert.equal(server.of('pulls').length, before);
  fireEvent.keyDown(document.body, { key: 'r' });
  await waitFor(() => assert.deepEqual(server.of('pulls').at(-1), { tab: 'mine', refresh: true }));
  const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement;
  await waitFor(() => assert.equal(refresh.disabled, false));
  fireEvent.click(refresh);
  await waitFor(() => assert.equal(server.of('pulls').length, before + 2));

  const asked = confirm({ title: 'Push?', body: 'x', ok: 'Push' });
  const dialog = await screen.findByRole('dialog');
  fireEvent.keyDown(document.body, { key: 'r' });
  assert.equal(server.of('pulls').length, before + 2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await asked;
});

test('app: a question is a dialog; its button says yes, Cancel or Escape say no', async () => {
  const yes = confirm({ title: 'Delete feat/x?', body: <p>From api.</p>, ok: 'Delete', danger: true });
  const dialog = await screen.findByRole('dialog', { name: 'Delete feat/x?' });
  assert.ok(within(dialog).getByText('From api.'));
  assert.equal(within(dialog).getByRole('button', { name: 'Delete' }).className, 'btn danger');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  assert.equal(await yes, true);
  await waitFor(() => absent(screen.queryByRole('dialog')));

  const cancelled = confirm({ title: 'Push?', body: 'x', ok: 'Push' });
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  assert.equal(await cancelled, false);

  const escaped = confirm({ title: 'Push?', body: 'x', ok: 'Push' });
  await screen.findByRole('dialog');
  await painted();
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(await escaped, false);
});

test('app: toasts show at most four, eight details each, and go after a while: a failure later than the rest', async () => {
  const timers = holdTimers({ timeouts: [4000, 9000] });
  try {
    for (const n of [1, 2, 3, 4, 5]) toast('ok', `done ${n}`);
    toast('bad', 'failed', Array.from({ length: 10 }, (_, i) => `repo${i}: no`));
    await waitFor(() => assert.equal(document.querySelectorAll('.toast').length, 4));

    assert.deepEqual([...document.querySelectorAll('.toast')].map((t) => t.firstChild?.textContent), ['done 3', 'done 4', 'done 5', 'failed']);
    assert.equal(document.querySelectorAll('.toast.bad li').length, 8);
    assert.deepEqual([timers.pending(4000).length, timers.pending(9000).length], [5, 1]);

    timers.pending(9000)[0]!.fn();
    await waitFor(() => absent(document.querySelector('.toast.bad')));
  } finally {
    timers.restore();
  }
  assert.ok(server.calls.length > 0);
});

test('app: on its own, a shortcut is the browser\'s: nothing is posted to a window around it', () => {
  fireEvent.keyDown(document.body, { key: 'p', code: 'KeyP', keyCode: 80, metaKey: true, shiftKey: true });
  fireEvent.keyDown(document.body, { key: 'F1', code: 'F1', keyCode: 112 });
  assert.deepEqual(posted, []);
});

test('app: no picks kept by the server nor by this browser: none are sent', () => {
  assert.deepEqual(server.of('setPrefs'), []);
});
