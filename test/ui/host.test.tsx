import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { screen, waitFor } from '@testing-library/preact';

import type { Tools } from '../../src/shared/api';
import { counts, pr, run, tools } from './fixtures';
import { fakeServer } from './server';
import { absent } from './view';

// Inside a Claudestrator that draws the header over the page (&bar=1), opened at a pull request from its Home.
history.replaceState(null, '', '/?token=fr4me&embed=1&bar=1&page=pulls&item=acme%2Fapi%239');
type Said = { type: string } & Record<string, unknown>;
const posted: Said[] = [];
window.parent.postMessage = ((message: Said) => void posted.push(message)) as typeof window.postMessage;
const last = (type: string): Said | undefined => posted.filter((m) => m.type === `claudestrator:${type}`).at(-1);
const used = (type: string, data: Record<string, unknown>, source: Window | null = window.parent): boolean => window.dispatchEvent(new MessageEvent('message', { data: { type: `claudestrator:${type}`, ...data }, source }));

let gh: Tools['gh'] = { ok: false, user: null, error: 'You are not logged into any GitHub hosts.' };
const me = { host: 'github.com', login: 'me', active: true, ok: true };
const work = { host: 'github.com', login: 'work', active: false, ok: true };
const server = fakeServer({
  overview: () => ({ root: '/work', version: '0.1.0', tools: tools({ gh }), prefs: null }),
  accounts: () => ({ accounts: [me, work] }),
  switchAccount: (p) => ({ accounts: [me, work].map((a) => ({ ...a, active: a.login === p.login })) }),
  pulls: (p) => ({ counts, total: 1, items: p.tab === 'review' ? [pr({ number: 9, title: 'Retry', asked: true })] : [], owners: ['acme'], at: '' }),
  checkouts: () => ({ repos: [], at: '', fetchedAt: null }),
  runs: () => [run({ state: 'awaiting-push' })],
});
await import('../../src/ui/main');

test('host: not signed in to GitHub, Claudestrator is told the steps left; the page itself shows none, and asks GitHub nothing', async () => {
  await waitFor(() => assert.ok(last('setup')?.['setup']));
  const setup = last('setup')!['setup'] as { title: string; steps: { title: string; text: string; state: string; action?: unknown }[] };
  assert.equal(setup.title, 'Git needs one more step');
  assert.deepEqual(setup.steps.map((s) => [s.title, s.state]), [['githor is installed', 'done'], ['Git is here', 'done'], ['Sign in to GitHub', 'now']]);
  assert.match(setup.steps[2]!.text, /gh auth login.*You are not logged into any GitHub hosts/);
  assert.deepEqual(setup.steps[2]!.action, { id: 'again', label: 'Check again' });
  absent(document.querySelector('.topbar'), "the page's own header");
  absent(document.querySelector('.setup'));
  assert.deepEqual(server.of('pulls'), []);
});

test('host: checked again once you signed in, the page opens, at the pull request it was opened for', async () => {
  gh = { ok: true, user: 'me' };
  used('setup-used', { id: 'again' }, null);
  assert.equal(server.of('overview').length, 1, 'only its host is heard');
  used('setup-used', { id: 'again' });
  await screen.findByText('Retry');
  assert.deepEqual(server.of('overview').map((p) => p.refresh), [false, true]);
  assert.equal(last('setup')?.['setup'], null);
  assert.equal(server.of('pulls')[0]?.tab, 'review');
  assert.ok(document.getElementById('acme/api#9')?.classList.contains('sought'));
});

test("host: the account and the refresh are in Claudestrator's header; what is used there acts here", async () => {
  await waitFor(() => assert.equal((last('bar')?.['items'] as { label?: string }[])[0]?.label, 'me'));
  const items = last('bar')!['items'] as { id: string; kind: string; options?: { id: string; label: string; on: boolean }[] }[];
  assert.deepEqual(items.map((i) => [i.id, i.kind]), [['account', 'menu'], ['refresh', 'button']]);
  assert.deepEqual(items[0]!.options, [{ id: 'github.com me', label: 'me on github.com', on: true }, { id: 'github.com work', label: 'work on github.com', on: false }]);

  used('bar-used', { id: 'refresh' });
  await waitFor(() => assert.equal(server.of('pulls').at(-1)?.refresh, true));
  used('bar-used', { id: 'account', value: 'github.com work' });
  await waitFor(() => assert.deepEqual(server.of('switchAccount'), [{ host: 'github.com', login: 'work' }]));
  await waitFor(() => assert.equal((last('bar')?.['items'] as { label?: string }[])[0]?.label, 'work'));
});

test('host: a change that begins to wait for your push is news at once', () => {
  assert.ok(last('news'));
});
