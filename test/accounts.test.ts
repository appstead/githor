// The GitHub account gh acts as: read from `gh auth status`, again only once gh's hosts file changed, and switched.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import type { RunResult, Runner } from '../src/server/exec.js';
import { ghHostsFile, GitHub, parseAccounts } from '../src/server/github.js';

const STATUS = (active: string) => ({
  hosts: {
    'github.com': [
      { state: 'success', active: active === 'work-dev', host: 'github.com', login: 'work-dev', tokenSource: 'keyring', scopes: 'repo' },
      { state: 'success', active: active === 'me', host: 'github.com', login: 'me', tokenSource: 'keyring', scopes: 'repo' },
    ],
    'ghe.acme.io': [{ state: 'error', active: true, host: 'ghe.acme.io', login: 'ops', tokenSource: 'keyring' }],
  },
});

test('accounts: each host’s, the active first, a token that no longer works marked', () => {
  assert.deepEqual(parseAccounts(STATUS('me')), [
    { host: 'ghe.acme.io', login: 'ops', active: true, ok: false },
    { host: 'github.com', login: 'me', active: true, ok: true },
    { host: 'github.com', login: 'work-dev', active: false, ok: true },
  ]);
  assert.deepEqual(parseAccounts({ hosts: { 'github.com': [{ host: 'github.com' }, 'x'] } }), []);
  assert.deepEqual(parseAccounts(null), []);
});

test("accounts: gh's hosts file is where GH_CONFIG_DIR, XDG or the platform puts it", () => {
  assert.equal(ghHostsFile({ GH_CONFIG_DIR: '/c' }, '/h', 'darwin'), path.join('/c', 'hosts.yml'));
  assert.equal(ghHostsFile({ XDG_CONFIG_HOME: '/x' }, '/h', 'linux'), path.join('/x', 'gh', 'hosts.yml'));
  assert.equal(ghHostsFile({ AppData: 'C:\\A' }, 'C:\\h', 'win32'), path.join('C:\\A', 'GitHub CLI', 'hosts.yml'));
  assert.equal(ghHostsFile({}, '/h', 'darwin'), path.join('/h', '.config', 'gh', 'hosts.yml'));
});

/** gh with these accounts: `gh auth switch` makes another the active one and touches the hosts file, as gh does. */
function fakeGh(start: string) {
  const state = { active: start, stamp: 1, calls: [] as string[][] };
  const ok = (stdout: string, code = 0): RunResult => ({ code, stdout, stderr: '', timedOut: false });
  const runner: Runner = {
    run: async (cmd, args) => {
      assert.equal(cmd, 'gh');
      state.calls.push([...args]);
      if (args[0] === 'auth' && args[1] === 'status') return ok(JSON.stringify(STATUS(state.active)), 1);
      if (args[0] === 'auth' && args[1] === 'switch') {
        state.active = args[args.indexOf('--user') + 1] ?? '';
        state.stamp++;
        return ok('');
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    },
  };
  const github = new GitHub({ runner, cwd: '/', accountsStamp: async () => String(state.stamp) });
  return { state, github };
}

const active = (a: Awaited<ReturnType<GitHub['accounts']>>): string | undefined => a.accounts.find((x) => x.active && x.host === 'github.com')?.login;

test('accounts: gh is asked once while its hosts file stays as it is, and again once a terminal switched it', async () => {
  const { state, github } = fakeGh('work-dev');
  assert.equal(active(await github.accounts()), 'work-dev', 'gh auth status exits 1 for a broken token, and its accounts still count');
  await github.accounts();
  assert.equal(state.calls.length, 1, 'read once');
  // gh auth switch in a terminal.
  state.active = 'me';
  state.stamp++;
  assert.equal(active(await github.accounts()), 'me');
  assert.equal(state.calls.length, 2);
});

test('accounts: a switch runs gh auth switch for an account gh knows, and refuses any other', async () => {
  const { state, github } = fakeGh('work-dev');
  const after = await github.switchAccount({ host: 'github.com', login: 'me' });
  assert.equal(active(after), 'me');
  assert.deepEqual(state.calls.find((c) => c[1] === 'switch'), ['auth', 'switch', '--hostname', 'github.com', '--user', 'me']);
  await assert.rejects(github.switchAccount({ host: 'github.com', login: 'stranger' }), /not signed in to stranger/);
  await assert.rejects(github.switchAccount({ host: 'github.com', login: '--hostname' }), /not an account/);
  const switches = state.calls.filter((c) => c[1] === 'switch').length;
  await github.switchAccount({ host: 'github.com', login: 'me' });
  assert.equal(state.calls.filter((c) => c[1] === 'switch').length, switches, 'the active one is not switched to again');
});
