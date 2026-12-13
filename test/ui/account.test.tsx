import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/preact';

import type { GhAccount, GhAccounts } from '../../src/shared/api';
import { accountChanged, AccountChip } from '../../src/ui/account';
import { toasts, type Toast } from '../../src/ui/components';
import { fakeServer, type Fake } from './server';
import { holdTimers } from './timers';
import { setVisible, unmountAll } from './view';

let timers: ReturnType<typeof holdTimers>;
let toasted: Toast[];
let changed: string[];
let off: (() => void)[];
beforeEach(() => {
  setVisible(true);
  timers = holdTimers({ intervals: [10_000] });
  toasted = [];
  changed = [];
  off = [toasts.on((t) => toasted.push(t)), accountChanged.on((l) => changed.push(l))];
});
afterEach(async () => {
  // Preact ends an unmounted chip's effects after the next frame; till then it would hear the next test's events.
  await unmountAll();
  timers.restore();
  off.forEach((f) => f());
});

const account = (login: string, over: Partial<GhAccount> = {}): GhAccount => ({ host: 'github.com', login, active: false, ok: true, ...over });
const chip = (): HTMLElement => screen.getByRole('button', { name: /GitHub/ });

async function shown(state: { now: GhAccounts }): Promise<Fake> {
  const server = fakeServer({
    accounts: () => state.now,
    switchAccount: (p) => ({ accounts: state.now.accounts.map((a) => ({ ...a, active: a.login === p.login })) }),
  });
  render(<AccountChip />);
  await waitFor(() => assert.equal(server.of('accounts').length, 1));
  await waitFor(() => assert.doesNotMatch(chip().textContent ?? '', /GitHub…/));
  return server;
}

test("account: the active github.com account is shown first, green while its token works; another host's only when none is", async () => {
  await shown({ now: { accounts: [account('ghe-me', { host: 'ghe.example', active: true }), account('me', { active: true }), account('work')] } });
  assert.equal(chip().textContent, 'GitHubme');
  assert.ok(chip().querySelector('.dot.ok'));
  assert.equal(chip().title, 'gh acts as me on github.com');
  await unmountAll();

  await shown({ now: { accounts: [account('ghe-me', { host: 'ghe.example', active: true, ok: false })] } });
  assert.equal(chip().textContent, 'GitHubghe-me');
  assert.ok(chip().querySelector('.dot.bad'));
  assert.match(chip().title, /its token no longer works/);
});

test('account: signed in nowhere, or gh failing, it says so', async () => {
  await shown({ now: { accounts: [] } });
  assert.equal(chip().textContent, 'GitHubnot signed in');
  fireEvent.click(chip());
  assert.ok(screen.getByText('No account: run gh auth login in a terminal.'));
  await unmountAll();

  await shown({ now: { accounts: [], error: 'gh is not installed' } });
  assert.equal(chip().title, 'gh is not installed');
});

test('account: a switch on the page asks gh to switch, and every chip shows the new account', async () => {
  const state = { now: { accounts: [account('me', { active: true }), account('work', { ok: false })] } };
  const server = await shown(state);
  render(<AccountChip />);

  fireEvent.click(screen.getAllByRole('button', { name: /GitHub/ })[0]!);
  const other = screen.getByRole('menuitem', { name: /work/ });
  assert.match(other.textContent ?? '', /its token no longer works/);
  fireEvent.click(other);

  await waitFor(() => assert.deepEqual(server.of('switchAccount'), [{ host: 'github.com', login: 'work' }]));
  await waitFor(() => assert.deepEqual(screen.getAllByRole('button', { name: /GitHub/ }).map((b) => b.textContent), ['GitHubwork', 'GitHubwork']));
  assert.ok(changed.length > 0 && changed.every((l) => l === 'work'), 'what gh searches as changed, told by each chip');
});

test('account: a switch in a terminal is noticed at the next read, said once, and told to the page', async () => {
  const state = { now: { accounts: [account('me', { active: true }), account('work')] } };
  const server = await shown(state);
  timers.fire(10_000);
  await waitFor(() => assert.equal(server.of('accounts').length, 2));
  assert.deepEqual([toasted.length, changed.length], [0, 0], 'the same account says nothing');

  state.now = { accounts: [account('me'), account('work', { active: true })] };
  timers.fire(10_000);

  await waitFor(() => assert.equal(chip().textContent, 'GitHubwork'));
  assert.deepEqual(toasted.map((t) => [t.kind, t.text]), [['info', 'GitHub: now work']]);
  assert.deepEqual(changed, ['work']);
});

test('account: a hidden tab asks nothing; back to the window, it asks at once', async () => {
  const server = await shown({ now: { accounts: [account('me', { active: true })] } });

  setVisible(false);
  timers.fire(10_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(server.of('accounts').length, 1);

  setVisible(true);
  await waitFor(() => assert.equal(server.of('accounts').length, 2));
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => assert.equal(server.of('accounts').length, 3));
});
