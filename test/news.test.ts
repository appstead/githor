// What githor has for you, as Claudestrator asks for it each minute.
import assert from 'node:assert/strict';
import test from 'node:test';

import { NewsReader } from '../src/server/news.js';
import type { PullRequest, Run } from '../src/shared/api.js';

const pull = (over: Partial<PullRequest> = {}): PullRequest => ({ owner: 'acme', repo: 'api', number: 7, title: 'Add things', url: 'https://github.com/acme/api/pull/7', author: 'alice', draft: false, review: 'required', checks: 'passing', failedChecks: 0, totalChecks: 4, merge: 'mergeable', behind: false, asked: true, labels: [], updatedAt: '', head: 'feat/x', base: 'main', fork: false, local: 'api', ...over });
const run = (over: Partial<Run> = {}): Run => ({ id: 'r1', kind: 'review', engine: 'claude', pr: { owner: 'acme', repo: 'api', number: 7, title: 'Add things', url: '' }, state: 'running', status: '', startedAt: '', ...over });

function reader({ runs = [], items = [], total = items.length }: { runs?: Run[]; items?: PullRequest[]; total?: number } = {}) {
  const at = { now: 0, searches: 0, fail: false };
  const news = new NewsReader({
    runs: async () => runs,
    asked: async () => {
      at.searches++;
      if (at.fail) throw new Error('gh is signed out');
      return { total, items };
    },
    now: () => at.now,
  });
  return { at, news };
}

test('news: the pull requests that ask your review, each with what it needs', async () => {
  const { news } = reader({ items: [pull(), pull({ number: 9, title: 'Retry', checks: 'failing', failedChecks: 1, totalChecks: 9 }), pull({ number: 4, title: 'Tariffs', checks: 'failing', merge: 'conflicting' }), pull({ number: 5, checks: 'failing', totalChecks: 0 }), pull({ number: 6, checks: 'none' }), pull({ number: 8 })], total: 12 });
  const n = await news.read();
  assert.deepEqual([n?.title, n?.count, n?.tone], ['12 pull requests to review', 12, 'plain']);
  assert.deepEqual(n?.items, [
    { page: 'pulls', id: 'acme/api#7', title: 'Add things', text: 'api #7 · checks pass', action: 'Review' },
    { page: 'pulls', id: 'acme/api#9', title: 'Retry', text: 'api #9 · 1 of 9 checks fail', action: 'Fix' },
    { page: 'pulls', id: 'acme/api#4', title: 'Tariffs', text: 'api #4 · conflicts', action: 'Resolve' },
    { page: 'pulls', id: 'acme/api#5', title: 'Add things', text: 'api #5 · checks fail', action: 'Fix' },
    { page: 'pulls', id: 'acme/api#6', title: 'Add things', text: 'api #6', action: 'Review' },
  ], 'five at most');
});

test('news: what waits for your push comes first, and is yours to answer', async () => {
  const { news } = reader({ runs: [run({ id: 'w' }), run({ id: 'p', kind: 'resolve-conflict', state: 'awaiting-push' }), { id: 'b', kind: 'rebase', engine: 'claude', branch: { repo: 'web', name: 'feat/y', onto: 'main' }, state: 'awaiting-push', status: '', startedAt: '' }], items: [pull()] });
  const n = await news.read();
  assert.deepEqual([n?.title, n?.count, n?.tone], ['2 changes wait for your push', 3, 'you']);
  assert.deepEqual(n?.items.map((i) => [i.page, i.id, i.title, i.action]), [
    ['pulls', 'run:p', 'The conflicts are resolved: api #7', 'Push'],
    ['checkouts', 'run:b', 'The rebase is done: feat/y in web', 'Push'],
    ['pulls', 'acme/api#7', 'Add things', 'Review'],
  ]);
});

test('news: nothing for you: what works is told; nothing at all, no news', async () => {
  assert.deepEqual(await reader({ runs: [run()] }).news.read(), { title: 'Reviewing api #7', count: 1, tone: 'run', items: [] });
  assert.equal((await reader({ runs: [run(), run({ id: 'r2' })] }).news.read())?.title, '2 agents at work');
  assert.equal(await reader({ runs: [run({ state: 'done' })] }).news.read(), null);
});

test('news: GitHub is searched once in three minutes, or at once after an action here; a search that fails is no news', async () => {
  const { at, news } = reader({ items: [pull()] });
  await news.read();
  at.now = 170_000;
  await news.read();
  assert.equal(at.searches, 1);
  at.now = 181_000;
  at.fail = true;
  assert.equal(await news.read(), null);
  assert.equal(at.searches, 2);
  at.fail = false;
  news.forget();
  assert.equal((await news.read())?.count, 1);
});
