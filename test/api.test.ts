// The page's requests: what cannot be undone is refused without `confirmed: true`, before any module is asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { handlers, type HandlerDeps } from '../src/server/api.js';
import { PrefsStore } from '../src/server/prefs.js';
import type { Method } from '../src/shared/api.js';

/** Modules that record every call and answer nothing in particular. */
function recording(): { deps: HandlerDeps; calls: string[] } {
  const calls: string[] = [];
  const fake = (name: string): unknown =>
    new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then') return undefined;
          return (...args: unknown[]) => {
            calls.push(`${name}.${String(prop)}`);
            return prop === 'localOf' ? 'api' : prop === 'path' ? '/r/api' : prop === 'write' ? (args[1] as () => unknown)() : Promise.resolve({});
          };
        },
      }
    );
  const deps = { root: '/r', version: '1', checkouts: fake('checkouts'), github: fake('github'), agents: fake('agents'), authoring: fake('authoring'), opener: fake('opener'), tools: async () => ({}), news: fake('news'), prefs: new PrefsStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'githor-api-')), 'prefs.json') }) } as unknown as HandlerDeps;
  return { deps, calls };
}

const PR = { owner: 'acme', repo: 'api', number: 1 };
const DESTRUCTIVE: [Method, Record<string, unknown>][] = [
  ['cleanBranches', { items: [{ repo: 'api', branch: 'old', why: 'gone', unique: 2 }] }],
  ['deleteBranch', { repo: 'api', branch: 'old', force: true }],
  ['prAction', { pr: PR, action: 'update-branch' }],
  ['prAction', { pr: PR, action: 'rerun-failed' }],
  ['prAction', { pr: PR, action: 'ready' }],
  ['prAction', { pr: PR, action: 'draft' }],
  ['commit', { repo: 'api', paths: ['a.txt'], message: 'fix: a', push: true }],
  ['createPr', { repo: 'api', branch: 'feat/x', base: 'main', title: 'feat: x', body: '', draft: false }],
  ['pushRepo', { repo: 'api' }],
  ['updatePr', { pr: PR, title: 'feat: x', body: '' }],
  ['pushRun', { id: 'abcd1234' }],
];

test('each method that cannot be undone does nothing without confirmed: true', async () => {
  for (const [method, params] of DESTRUCTIVE) {
    for (const confirmed of [undefined, false, 'true', 1]) {
      const { deps, calls } = recording();
      const handler = handlers(deps)[method] as (p: unknown) => Promise<unknown>;
      await assert.rejects(() => handler({ ...params, ...(confirmed !== undefined && { confirmed }) }), { code: 'needs_confirmation' }, `${method} ${JSON.stringify(params)} confirmed=${String(confirmed)}`);
      assert.deepEqual(calls, [], `${method}: no module was asked`);
    }
  }
});

test('confirmed, each reaches its module; what changes nothing needs no confirmation', async () => {
  for (const [method, params] of DESTRUCTIVE) {
    const { deps, calls } = recording();
    await (handlers(deps)[method] as (p: unknown) => Promise<unknown>)({ ...params, confirmed: true });
    assert.ok(calls.length > 0, method);
  }
  const { deps, calls } = recording();
  await handlers(deps).commit({ repo: 'api', paths: ['a.txt'], message: 'fix: a', push: false });
  await handlers(deps).prAction({ pr: PR, action: 'checkout' });
  assert.ok(calls.includes('authoring.commit') && calls.includes('github.action'));
  assert.ok(calls.includes('checkouts.write'), "a checkout switches the user's branch in the repository's write queue");
});

/** Like `recording`, with each call's arguments, and answers a test may set by `module.method`. */
function withArgs(answers: Record<string, unknown> = {}): { deps: HandlerDeps; calls: [string, unknown[]][] } {
  const calls: [string, unknown[]][] = [];
  const fake = (name: string): unknown =>
    new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then') return undefined;
          const key = `${name}.${String(prop)}`;
          return (...args: unknown[]) => {
            calls.push([key, args]);
            if (key in answers) return answers[key];
            return prop === 'localOf' ? 'api' : prop === 'path' ? `/r/${String(args[0])}` : prop === 'write' ? (args[1] as () => unknown)() : prop === 'githubOwners' ? ['acme'] : Promise.resolve({});
          };
        },
      }
    );
  const deps = { root: '/r', version: '1', checkouts: fake('checkouts'), github: fake('github'), agents: fake('agents'), authoring: fake('authoring'), opener: fake('opener'), tools: async () => ({ git: true }), news: fake('news'), prefs: new PrefsStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'githor-api-')), 'prefs.json') }) } as unknown as HandlerDeps;
  return { deps, calls };
}

test("branches: each carries the Claudestrator task that works on it; checkouts say when they were last fetched", async () => {
  const { deps } = withArgs({ 'checkouts.branches': [{ name: 'feat/x' }, { name: 'main' }], 'agents.tasksIn': new Map([['feat/x', { id: 'SHOP-1', title: 'Guest checkout' }]]), 'checkouts.list': [], 'checkouts.fetchedAt': '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(await call(deps, 'branches', { repo: 'api' }), [{ name: 'feat/x', task: { id: 'SHOP-1', title: 'Guest checkout' } }, { name: 'main' }]);
  assert.equal(((await call(deps, 'checkouts', {})) as { fetchedAt: string }).fetchedAt, '2026-01-01T00:00:00.000Z');
});

const call = (deps: HandlerDeps, method: Method, params: unknown): Promise<unknown> => (handlers(deps)[method] as (p: unknown) => Promise<unknown>)(params);
const OPTS = { model: 'sonnet', effort: 'low' };

test('params: what the page sends is narrowed before any module sees it; anything else is bad_params', async () => {
  const long = 'x'.repeat(301);
  const bad: [Method, unknown][] = [
    ['branches', {}],
    ['branches', { repo: '' }],
    ['branches', { repo: long }],
    ['branches', null],
    ['open', { repo: 'api', app: 'shell' }],
    ['pulls', { tab: 'everything' }],
    ['prAction', { pr: PR, action: 'merge', confirmed: true }],
    ['prAction', { pr: { repo: 'api', number: 1 }, action: 'checkout' }],
    ['startAgent', { pr: PR, kind: 'rebase', options: OPTS }],
    ['startAgent', { pr: PR, kind: 'review', options: { model: 'sonnet', effort: 'extreme' } }],
    ['startAgent', { pr: PR, kind: 'review', options: { effort: 'low' } }],
    ['cleanBranches', { items: 'all', confirmed: true }],
    ['cleanBranches', { items: Array.from({ length: 1001 }, () => ({})), confirmed: true }],
    ['cleanBranches', { items: [{ repo: 'api', branch: 'x', why: 'gone', unique: -1 }], confirmed: true }],
    ['cleanBranches', { items: [{ repo: 'api', branch: 'x', why: 'gone', unique: 1.5 }], confirmed: true }],
    ['cleanBranches', { items: [{ repo: 'api', branch: 'x', why: 'stale', unique: 0 }], confirmed: true }],
    ['suggestCommit', { repo: 'api', paths: 'a.txt', options: OPTS }],
    ['suggestCommit', { repo: 'api', paths: [''], options: OPTS }],
    ['suggestCommit', { repo: 'api', paths: [1], options: OPTS }],
    ['suggestCommit', { repo: 'api', paths: Array.from({ length: 5001 }, (_, i) => `f${i}`), options: OPTS }],
    ['commit', { repo: 'api', paths: ['a'], message: '   ', push: false }],
    ['commit', { repo: 'api', paths: ['a'], message: 'x'.repeat(20_001), push: false }],
    ['createPr', { repo: 'api', branch: 'b', base: 'main', title: '', body: '', draft: false, confirmed: true }],
    ['createPr', { repo: 'api', branch: 'b', base: 'main', title: 't', body: 'x'.repeat(65_001), draft: false, confirmed: true }],
    ['switchAccount', { host: 'github.com' }],
    ['rebase', { repo: 'api', branch: 'feat/x' }],
  ];
  for (const [method, params] of bad) {
    const { deps, calls } = withArgs();
    await assert.rejects(() => call(deps, method, params), { code: 'bad_params' }, `${method} ${JSON.stringify(params).slice(0, 80)}`);
    const lookups = ['checkouts.ensureRead', 'checkouts.githubOwners', 'checkouts.localOf', 'checkouts.path'];
    assert.deepEqual(calls.filter(([k]) => !lookups.includes(k)), [], `${method}: nothing was done, at most looked up`);
  }
});

test('params: each method hands its module exactly what it narrowed', async () => {
  const { deps, calls } = withArgs({ 'checkouts.branches': [], 'agents.tasksIn': new Map(), 'agents.dismiss': undefined, 'agents.log': { text: '', next: 0 } });
  const last = (key: string): unknown[] | undefined => calls.filter(([k]) => k === key).at(-1)?.[1];

  assert.deepEqual(await call(deps, 'overview', {}), { root: '/r', version: '1', tools: { git: true }, prefs: null });
  await call(deps, 'branches', { repo: 'api', extra: 'ignored' });
  assert.deepEqual(last('checkouts.branches'), ['api']);
  await call(deps, 'open', { repo: 'api', app: 'terminal' });
  assert.deepEqual(last('opener.open'), [{ app: 'terminal', dir: '/r/api' }]);
  await call(deps, 'startAgent', { pr: { ...PR, number: '1' }, kind: 'review', scenario: '', options: OPTS });
  assert.deepEqual(last('agents.start'), [{ pr: PR, kind: 'review', scenario: null, options: OPTS }], 'an empty scenario is none, a number in a string a number');
  await call(deps, 'runLog', { id: 'r1', from: 'abc' });
  assert.deepEqual(last('agents.log'), ['r1', 0]);
  await call(deps, 'dismissRun', { id: 'r1' });
  assert.deepEqual(last('agents.dismiss'), ['r1']);
  await call(deps, 'stopRun', { id: 'r1' });
  assert.deepEqual(last('agents.stop'), ['r1']);
  await call(deps, 'prDraft', { repo: 'api', branch: 'feat/x', base: '', write: 'yes', options: OPTS });
  assert.deepEqual(last('authoring.prDraft'), [{ repo: 'api', branch: 'feat/x', base: null, write: false, options: OPTS }], 'only true is true');
  await call(deps, 'createPr', { repo: 'api', branch: 'feat/x', base: 'main', title: 'T', body: '', draft: true, confirmed: true });
  assert.deepEqual(last('authoring.createPr'), [{ repo: 'api', branch: 'feat/x', base: 'main', title: 'T', body: '', draft: true, confirmed: true }]);
  await call(deps, 'switchAccount', { host: 'github.com', login: 'me' });
  assert.deepEqual(last('github.switchAccount'), [{ host: 'github.com', login: 'me' }]);
  await call(deps, 'rebase', { repo: 'api', branch: 'feat/x', options: OPTS });
  assert.deepEqual(last('agents.rebase'), [{ repo: 'api', branch: 'feat/x', options: OPTS }]);
  await call(deps, 'describePr', { pr: PR, options: OPTS });
  assert.deepEqual(last('authoring.describePr'), [{ pr: PR, options: OPTS }]);
  await call(deps, 'changes', { repo: 'api' });
  assert.deepEqual(last('authoring.changes'), ['api']);
  await call(deps, 'cleanBranches', { items: [{ repo: 'api', branch: 'old', why: 'gone', unique: null }], confirmed: true });
  assert.deepEqual(last('checkouts.cleanBranches'), [[{ repo: 'api', branch: 'old', why: 'gone', unique: null }], true]);
  for (const m of ['checkouts', 'fetchAll', 'updateMain', 'cleanCandidates', 'scenarios', 'runs', 'accounts'] as const) await call(deps, m, {});
  for (const k of ['checkouts.list', 'checkouts.fetchAll', 'checkouts.updateMain', 'checkouts.cleanCandidates', 'agents.scenarios', 'agents.list', 'github.accounts']) assert.ok(last(k), k);
  await call(deps, 'updateRepo', { repo: 'api' });
  assert.deepEqual(last('checkouts.updateRepo'), ['api']);
  await call(deps, 'checkout', { repo: 'api', branch: 'feat/x' });
  assert.deepEqual(last('checkouts.checkout'), ['api', 'feat/x']);
});

test('pulls: searched where the checkouts are on GitHub, each found matched to its checkout here', async () => {
  const { deps, calls } = withArgs({ 'github.pulls': Promise.resolve({ counts: { mine: 1 }, total: 1, items: [] }), 'checkouts.localOf': 'api-local' });

  const r = (await call(deps, 'pulls', { tab: 'mine', refresh: true })) as { owners: string[]; at: string };

  const asked = calls.find(([k]) => k === 'github.pulls')![1][0] as { tab: string; owners: string[]; refresh: boolean; localOf: (o: string, n: string) => string | null };
  assert.deepEqual([asked.tab, asked.owners, asked.refresh], ['mine', ['acme'], true]);
  assert.equal(asked.localOf('acme', 'api'), 'api-local');
  assert.deepEqual(r.owners, ['acme']);
  assert.ok(!Number.isNaN(Date.parse(r.at)));
});

test("pull request action: a checkout with no checkout here goes to gh without the repository's queue", async () => {
  const { deps, calls } = withArgs({ 'checkouts.localOf': null });

  await call(deps, 'prAction', { pr: PR, action: 'checkout' });

  assert.ok(!calls.some(([k]) => k === 'checkouts.write'));
  assert.deepEqual(calls.find(([k]) => k === 'github.action')?.[1], [{ pr: PR, action: 'checkout', cwd: null }]);
});

test('the overview has the picks kept, none at first; setPrefs keeps them narrowed and answers what it kept', async () => {
  const { deps } = recording();
  const h = handlers(deps);
  assert.equal((await h.overview({})).prefs, null);
  const kept = await h.setPrefs({ prefs: { model: 'opus', effort: 'extreme', scenario: 'ccpr', writer: { model: 'haiku', effort: 'low' }, extra: 1 } });
  assert.deepEqual(kept, { model: 'opus', effort: 'medium', scenario: 'ccpr', writer: { model: 'haiku', effort: 'low' } });
  assert.deepEqual(await deps.prefs.load(), kept);
  assert.deepEqual((await h.overview({})).prefs, kept);
  assert.deepEqual((await h.setPrefs({})).model, 'sonnet', 'no prefs at all: the defaults');
});
