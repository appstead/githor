import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Refusal, fakeServer } from './server';

// The page was opened at http://127.0.0.1:4000/#token=t0k (dom.ts); api.ts reads it once, when it loads.
const { ApiFailure, call, embedded, openLink, startPage } = await import('../../src/ui/api');

test('page api: the token from the fragment is sent with each call, kept for reloads and gone from the address', async () => {
  const server = fakeServer({ overview: () => ({ root: '/r', version: '1', tools: { git: true, claude: false, claudestrator: null, gh: { ok: true, user: 'me' } }, prefs: null }) });

  await call('overview', { refresh: false });

  assert.equal(server.calls[0]?.token, 't0k');
  assert.equal(sessionStorage.getItem('githor-token'), 't0k');
  assert.equal(location.hash, '');
  assert.equal(location.href, 'http://127.0.0.1:4000/');
  assert.equal(embedded, false);
  assert.equal(startPage, 'pulls');
});

test('page api: a refusal keeps its code; a lost session and a server that is gone each say what to do', async () => {
  fakeServer({ overview: () => Promise.reject(new Refusal('no_owners', 'none here')) });
  await assert.rejects(call('overview', { refresh: false }), (e: unknown) => e instanceof ApiFailure && e.code === 'no_owners' && e.message === 'none here');

  globalThis.fetch = async () => new Response('forbidden', { status: 403 });
  await assert.rejects(call('overview', { refresh: false }), (e: unknown) => e instanceof ApiFailure && e.code === 'no_token');

  globalThis.fetch = async () => Promise.reject(new TypeError('Failed to fetch'));
  await assert.rejects(call('overview', { refresh: false }), (e: unknown) => e instanceof ApiFailure && e.code === 'offline');
});

test('page api: on its own, a link opens in a new tab with no opener', () => {
  const opened: unknown[][] = [];
  window.open = ((...args: unknown[]) => (opened.push(args), null)) as typeof window.open;

  openLink('https://github.com/a/b/pull/1');

  assert.deepEqual(opened, [['https://github.com/a/b/pull/1', '_blank', 'noopener,noreferrer']]);
});
