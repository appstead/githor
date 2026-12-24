// What gh, claudestrator and Claude Code print, narrowed into githor's types.
import assert from 'node:assert/strict';
import test from 'node:test';

import { readable } from '../src/server/claude.js';
import { parseScenarios, parseStarted, parseTasks } from '../src/server/claudestrator.js';
import { checkRef, failedRuns, parseSearch, searchQuery, tabSearch, TABS } from '../src/server/github.js';
import { openCommand, Opener } from '../src/server/opener.js';

const node = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  number: 504,
  title: 'feat: serve several operators',
  url: 'https://github.com/acme/api/pull/504',
  isDraft: false,
  updatedAt: '2026-12-11T10:00:00Z',
  headRefName: 'feat/x',
  baseRefName: 'main',
  mergeable: 'CONFLICTING',
  reviewDecision: 'REVIEW_REQUIRED',
  isCrossRepository: false,
  author: { login: 'dev' },
  repository: { name: 'api', owner: { login: 'acme' } },
  labels: { nodes: [{ name: 'bug' }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
  ...over,
});

test('search: every tab counted and the shown one listed, in one request', () => {
  const q = searchQuery(TABS, 'mine');
  for (const t of TABS) assert.match(q, new RegExp(`${t}: search\\(query: \\$q_${t}, type: ISSUE, first: 1\\)`));
  assert.match(q, /items: search\(query: \$q_mine, type: ISSUE, first: 100\)/);
  assert.equal(tabSearch('review', 'org:acme user:dev'), 'is:pr is:open archived:false org:acme user:dev review-requested:@me sort:updated-desc');
  assert.equal(tabSearch('open', 'org:acme'), 'is:pr is:open archived:false org:acme sort:updated-desc');
});

test('search: a pull request with its review, checks, conflicts, labels and local checkout', () => {
  const json = { data: { viewer: { login: 'dev' }, assigned: { issueCount: 0 }, review: { issueCount: 1 }, mine: { issueCount: 6 }, open: { issueCount: 21 }, drafts: { issueCount: 8 }, items: { issueCount: 2, nodes: [node(), { unrelated: true }] } } };
  const r = parseSearch(json, (o, n) => (o === 'acme' && n === 'api' ? 'api-checkout' : null));
  assert.deepEqual(r.counts, { assigned: 0, review: 1, mine: 6, open: 21, drafts: 8 });
  assert.equal(r.items.length, 1, 'a node that is no pull request is left out');
  assert.deepEqual(r.items[0], { owner: 'acme', repo: 'api', number: 504, title: 'feat: serve several operators', url: 'https://github.com/acme/api/pull/504', author: 'dev', draft: false, review: 'required', checks: 'failing', failedChecks: 0, totalChecks: 0, merge: 'conflicting', behind: false, asked: false, labels: ['bug'], updatedAt: '2026-12-11T10:00:00Z', head: 'feat/x', base: 'main', fork: false, local: 'api-checkout' });
  const bare = parseSearch({ data: { items: { nodes: [node({ commits: { nodes: [] }, reviewDecision: null, mergeable: 'UNKNOWN', author: null })] } } }, () => null).items[0]!;
  assert.deepEqual([bare.checks, bare.review, bare.merge, bare.author], ['none', 'none', 'unknown', 'ghost']);
});

test('pull request references are checked before they reach a command line', () => {
  assert.deepEqual(checkRef({ owner: 'acme', repo: 'api.v2', number: 3 }), { owner: 'acme', repo: 'api.v2', number: 3 });
  assert.throws(() => checkRef({ owner: 'acme; rm -rf', repo: 'api', number: 3 }), { code: 'bad_pr' });
  assert.throws(() => checkRef({ owner: 'acme', repo: 'api', number: -1 }), { code: 'bad_pr' });
});

test('re-run: only the failed checks that are GitHub Actions runs, each run once', () => {
  const checks = [
    { name: 'lint', state: 'FAILURE', link: 'https://github.com/acme/api/actions/runs/11/job/1' },
    { name: 'test', state: 'FAILURE', link: 'https://github.com/acme/api/actions/runs/11/job/2' },
    { name: 'build', state: 'SUCCESS', link: 'https://github.com/acme/api/actions/runs/12/job/3' },
    { name: 'jenkins', state: 'FAILURE', link: 'https://jenkins.example/job/9' },
  ];
  assert.deepEqual(failedRuns(checks), ['11']);
});

test('claudestrator: scenarios, a started task and task states read from --json', () => {
  assert.deepEqual(parseScenarios([{ id: 'pr-review', label: 'PR review', description: 'd' }, { id: 'deliver', label: 'Deliver', takesPr: false }, { label: 'no id' }]), [{ id: 'pr-review', label: 'PR review', description: 'd' }]);
  assert.deepEqual(parseStarted({ taskId: 't-1', created: true }), { taskId: 't-1', skipped: null, created: true });
  assert.equal(parseStarted({ taskId: 't-1', created: false, skipped: 'reviewed' }).skipped, 'reviewed');
  assert.throws(() => parseStarted({}));
  const tasks = parseTasks([{ taskId: 'a', state: 'done', status: 'Done' }, { taskId: 'b', state: 'waiting', status: 'Approve push' }, { taskId: 'c', state: 'elsewhere' }]);
  assert.deepEqual([...tasks].map(([id, t]) => [id, t.state, t.status]), [['a', 'done', 'Done'], ['b', 'waiting', 'Approve push'], ['c', 'running', '']]);
});

test("claude: stream-json becomes lines a person can follow; what is not JSON is kept", () => {
  assert.deepEqual(readable(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.\nNow.' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'src/a.ts' } }] } })), ['Looking.', 'Now.', '→ Edit src/a.ts']);
  assert.deepEqual(readable(JSON.stringify({ type: 'result', is_error: false })), ['✓ finished']);
  assert.deepEqual(readable(JSON.stringify({ type: 'system' })), []);
  assert.deepEqual(readable(JSON.stringify({ type: 'result', is_error: true, result: 'Credit balance is too low' })), ['✗ Credit balance is too low']);
  assert.deepEqual(readable(JSON.stringify({ type: 'result', is_error: true })), ['✗ failed']);
  assert.deepEqual(readable('Error: not logged in'), ['Error: not logged in']);
});

test('open: each app per platform, as an argument array', () => {
  assert.deepEqual(openCommand({ app: 'terminal', dir: '/r/a', platform: 'darwin', env: { GITHOR_TERMINAL: 'iTerm' } }), ['open', ['-a', 'iTerm', '/r/a']]);
  assert.deepEqual(openCommand({ app: 'finder', dir: '/r/a', platform: 'linux', env: {} }), ['xdg-open', ['/r/a']]);
  assert.deepEqual(openCommand({ app: 'editor', dir: '/r/a', platform: 'win32', env: {} }), ['code.cmd', ['/r/a']], "VS Code's launcher on Windows is a .cmd");
});

test("open on Windows: explorer's exit code 1 is how it says it opened the folder; another program's 1 is a failure", async () => {
  const runner = (code: number) => ({ run: async () => ({ code, stdout: '', stderr: 'no', timedOut: false }) });
  await new Opener(runner(1), { platform: 'win32', env: {} }).open({ app: 'finder', dir: 'C:\\r\\a' });
  await assert.rejects(() => new Opener(runner(1), { platform: 'win32', env: {} }).open({ app: 'editor', dir: 'C:\\r\\a' }), { code: 'open_failed' });
});
