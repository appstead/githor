// The page's requests: what cannot be undone is refused without `confirmed: true`, before any module is asked.
import assert from 'node:assert/strict';
import test from 'node:test';

import { handlers, type HandlerDeps } from '../src/server/api.js';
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
  const deps = { root: '/r', version: '1', checkouts: fake('checkouts'), github: fake('github'), agents: fake('agents'), authoring: fake('authoring'), opener: fake('opener'), tools: async () => ({}) } as unknown as HandlerDeps;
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
