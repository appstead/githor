import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/preact';

import { repo, run, tools } from './fixtures';
import { fakeServer } from './server';
import { absent } from './view';

// Inside Claudestrator: its frame passes the token in the query, with embed=1 and the page to show.
history.replaceState(null, '', '/?token=fr4me&embed=1&page=checkouts');
sessionStorage.setItem('githor-page', 'pulls');
const posted: unknown[] = [];
window.parent.postMessage = ((message: unknown) => void posted.push(message)) as typeof window.postMessage;

const server = fakeServer({
  overview: () => ({ root: '/work', version: '0.1.0', tools: tools({ claudestrator: { command: 'claudestrator', workspace: null } }), prefs: { model: 'opus', effort: 'high', scenario: 'ccpr', writer: { model: 'haiku', effort: 'low' } } }),
  accounts: () => ({ accounts: [] }),
  checkouts: () => ({ repos: [repo()], at: new Date().toISOString(), fetchedAt: null }),
  runs: () => [run({ id: 'task', engine: 'claudestrator', taskId: 't-42', state: 'running' })],
});
const { embedded, openLink } = await import('../../src/ui/api');
const { usePrefs } = await import('../../src/ui/prefs');
await import('../../src/ui/main');
await screen.findByText('/work · 1 repository');

test('embedded: the token from the query is sent, then taken out of the address; the rest of the query stays', () => {
  assert.equal(server.calls[0]?.token, 'fr4me');
  assert.equal(location.search, '?embed=1&page=checkouts');
  assert.equal(sessionStorage.getItem('githor-token'), 'fr4me');
  assert.equal(embedded, true);
});

test("embedded: the page Claudestrator asks for is shown, whatever was kept, and the tab is not kept for the host's next one", () => {
  assert.equal(document.title, 'Checkouts · githor');
  assert.equal(sessionStorage.getItem('githor-page'), 'pulls');
  assert.equal(document.documentElement.classList.contains('embed'), true);
});

test('embedded: in a Claudestrator that draws no header for it, the account and the refresh are in a row of the page; no brand, no tabs', () => {
  assert.ok(screen.getByRole('button', { name: 'Refresh' }));
  assert.ok(document.querySelector('.topbar .account'));
  absent(document.querySelector('.topbar .brand'));
  absent(screen.queryByRole('tab'));
  assert.equal(posted.some((m) => /claudestrator:(bar|setup)/.test((m as { type: string }).type)), false, 'and it is told of none');
});

test('embedded: the page says it is ready for its theme, and takes the theme only from its host', () => {
  assert.deepEqual(posted[0], { type: 'claudestrator:ready' });
  const style = document.documentElement.style;
  const theme = { type: 'claudestrator:theme', kind: 'light', tokens: { 'bg-app': '#ffffff', 'text-primary': '#111111' } };

  window.dispatchEvent(new MessageEvent('message', { data: { ...theme, tokens: { 'bg-app': '#ff0000' } }, source: null }));
  assert.equal(style.getPropertyValue('--gh-bg'), '', 'a message from another window changes nothing');
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'other' }, source: window.parent }));
  assert.equal(style.getPropertyValue('--gh-bg'), '');

  window.dispatchEvent(new MessageEvent('message', { data: theme, source: window.parent }));
  assert.equal(style.getPropertyValue('--gh-bg'), '#ffffff');
  assert.equal(style.getPropertyValue('--gh-text'), '#111111');
  assert.equal(style.getPropertyValue('color-scheme'), 'light');
});

test('embedded: links and Claudestrator tasks open through the host, which can open windows', async () => {
  openLink('https://github.com/acme/api/pull/7');
  assert.deepEqual(posted.at(-1), { type: 'claudestrator:open-url', url: 'https://github.com/acme/api/pull/7' });

  fireEvent.click(await screen.findByRole('button', { name: 'Open the task' }));
  await waitFor(() => assert.deepEqual(posted.at(-1), { type: 'claudestrator:open-task', taskId: 't-42' }));
});

test("embedded: a shortcut the page does not handle goes to Claudestrator, for the editor's keybindings; typing does not", () => {
  const before = posted.length;
  fireEvent.keyDown(document.body, { key: 'p', code: 'KeyP', keyCode: 80, metaKey: true, shiftKey: true });
  fireEvent.keyDown(document.body, { key: 'F1', code: 'F1', keyCode: 112 });
  fireEvent.keyDown(document.body, { key: 'r', code: 'KeyR', keyCode: 82 });
  const handled = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
  handled.preventDefault();
  document.body.dispatchEvent(handled);
  assert.deepEqual(posted.slice(before), [
    { type: 'claudestrator:keydown', key: 'p', code: 'KeyP', keyCode: 80, ctrlKey: false, metaKey: true, altKey: false, shiftKey: true, repeat: false },
    { type: 'claudestrator:keydown', key: 'F1', code: 'F1', keyCode: 112, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false },
  ]);
});

test('embedded: the picks are the ones the server keeps, from before this port, and none are sent back', () => {
  function Shows() {
    const [p] = usePrefs();
    return <span data-testid="picks">{`${p.model} ${p.effort} ${p.scenario ?? '-'} ${p.writer.model} ${p.writer.effort}`}</span>;
  }
  render(<Shows />);
  assert.equal(screen.getByTestId('picks').textContent, 'opus high ccpr haiku low');
  assert.deepEqual(server.of('setPrefs'), []);
});
