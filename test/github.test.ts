// gh as githor drives it: searches, actions on a pull request, what agents and the writer read, and how failures read.
import assert from 'node:assert/strict';
import test from 'node:test';

import type { RunOptions, RunResult, Runner } from '../src/server/exec.js';
import { GitHub, LOGS_KEEP, parseSearch } from '../src/server/github.js';

const ok = (stdout: string, code = 0): RunResult => ({ code, stdout, stderr: '', timedOut: false });
const failed = (stderr: string, code = 1): RunResult => ({ code, stdout: '', stderr, timedOut: false });
const PR = { owner: 'acme', repo: 'api', number: 7 };

interface Call {
  args: string[];
  cwd: string;
  input?: string;
}

/** gh answering each command by the first handler whose words start it; every call kept. */
function fakeGh(answers: [string, (args: readonly string[]) => RunResult][], viewer = 'me') {
  const calls: Call[] = [];
  const runner: Runner = {
    async run(cmd: string, args: readonly string[], opts: RunOptions) {
      assert.equal(cmd, 'gh');
      calls.push({ args: [...args], cwd: opts.cwd, ...(opts.input !== undefined && { input: opts.input }) });
      if (args[0] === 'auth' && args[1] === 'status') return ok(JSON.stringify({ hosts: { 'github.com': [{ host: 'github.com', login: viewer, active: true, state: 'success' }] } }));
      const line = args.join(' ');
      const hit = answers.find(([start]) => line.startsWith(start));
      if (!hit) throw new Error(`unexpected gh ${line}`);
      return hit[1](args);
    },
  };
  return { calls, github: new GitHub({ runner, cwd: '/root', accountsStamp: async () => 'same' }) };
}
const of = (calls: Call[], start: string): Call[] => calls.filter((c) => c.args.join(' ').startsWith(start));

const search = (title: string) => ({
  data: {
    viewer: { login: 'me' },
    mine: { issueCount: 1 },
    items: { issueCount: 1, nodes: [{ number: 7, title, url: 'https://github.com/acme/api/pull/7', headRefName: 'feat/x', baseRefName: 'main', repository: { name: 'api', owner: { login: 'acme' } } }] },
  },
});

test('failed logs: the end of each failed run, a few runs, and never more than LOGS_KEEP in all', async () => {
  const runs = Array.from({ length: 12 }, (_, i) => ({ name: `job ${i}`, state: 'FAILURE', link: `https://github.com/acme/api/actions/runs/${100 + i}/job/1` }));
  const viewed: string[] = [];
  const runner: Runner = {
    async run(_cmd, args) {
      if (args[1] === 'checks') return ok(JSON.stringify(runs), 1);
      viewed.push(args[2]!);
      return ok(`${'x'.repeat(5000)}\n`.repeat(400));
    },
  };
  const logs = await new GitHub({ runner, cwd: '/', accountsStamp: async () => 'a' }).failedLogs({ owner: 'acme', repo: 'api', number: 1 });
  assert.ok(logs.length <= LOGS_KEEP, `${logs.length} characters`);
  assert.ok(viewed.length < runs.length, 'not every run is read');
  assert.match(logs, /more failed runs left out/);
});

test('status: the login gh acts as; a gh that cannot reach GitHub says why', async () => {
  assert.deepEqual(await fakeGh([['api user', () => ok('me\n')]]).github.status(), { ok: true, user: 'me' });
  assert.deepEqual(await fakeGh([['api user', () => failed('error connecting to api.github.com')]]).github.status(), { ok: false, user: null, error: 'error connecting to api.github.com' });
});

test('accounts: gh auth status that prints no JSON leaves no account, and says why', async () => {
  const runner: Runner = { run: async () => failed('gh: command not found', 127) };

  assert.deepEqual(await new GitHub({ runner, cwd: '/', accountsStamp: async () => 's' }).accounts(), { accounts: [], error: 'gh: command not found' });
});

test('pulls: one search for every tab, scoped to each owner as a user or an organisation, asked once per owner', async () => {
  const { calls, github } = fakeGh([
    ['api graphql -f query=query {', () => ok(JSON.stringify({ data: { o0: { __typename: 'Organization' }, o1: { __typename: 'User' } } }))],
    ['api graphql', () => ok(JSON.stringify(search('First')))],
  ]);
  const localOf = (o: string, n: string): string | null => (o === 'acme' && n === 'api' ? 'api' : null);

  const first = await github.pulls({ tab: 'mine', owners: ['acme', 'dev', 'bad name!'], refresh: false, localOf });
  await github.pulls({ tab: 'review', owners: ['acme', 'dev', 'bad name!'], refresh: false, localOf });

  assert.deepEqual(first.items.map((p) => [p.number, p.local]), [[7, 'api']]);
  assert.equal(of(calls, 'api graphql -f query=query {').length, 1, "each owner's kind is asked once");
  const searches = of(calls, 'api graphql -f query=query($q_');
  assert.equal(searches.length, 2);
  assert.ok(searches[0]!.args.includes('q_mine=is:pr is:open archived:false org:acme user:dev author:@me sort:updated-desc'), searches[0]!.args.join(' '));
  assert.ok(!searches[0]!.args.some((a) => a.includes('bad name')), 'a name GitHub cannot have never reaches the query');
});

test('pulls: a tab asked again within seconds is the last answer, unless refreshed; another account searches anew', async () => {
  let title = 'First';
  const answers: [string, (a: readonly string[]) => RunResult][] = [
    ['api graphql -f query=query {', () => ok(JSON.stringify({ data: { o0: { __typename: 'User' } } }))],
    ['api graphql', () => ok(JSON.stringify(search(title)))],
  ];
  const { calls, github } = fakeGh(answers);
  const ask = (refresh: boolean) => github.pulls({ tab: 'mine', owners: ['dev'], refresh, localOf: () => null });

  assert.equal((await ask(false)).items[0]?.title, 'First');
  title = 'Second';
  assert.equal((await ask(false)).items[0]?.title, 'First', 'from the cache');
  assert.equal((await ask(true)).items[0]?.title, 'Second');
  assert.equal(of(calls, 'api graphql -f query=query($q_').length, 2);

  const other = fakeGh(answers, 'someone-else');
  await other.github.pulls({ tab: 'mine', owners: ['dev'], refresh: false, localOf: () => null });
  assert.equal(of(other.calls, 'api graphql -f query=query($q_').length, 1);
});

test('pulls: no GitHub repository under the root, nothing to search; gh failing or printing no JSON says so', async () => {
  await assert.rejects(fakeGh([]).github.pulls({ tab: 'mine', owners: [], refresh: false, localOf: () => null }), { code: 'no_owners' });

  const down = fakeGh([['api graphql', () => failed('HTTP 502: Bad Gateway')]]);
  await assert.rejects(down.github.pulls({ tab: 'mine', owners: ['dev'], refresh: false, localOf: () => null }), { code: 'gh_failed', message: 'HTTP 502: Bad Gateway' });

  const garbled = fakeGh([['api graphql', () => ok('<html>')]]);
  await assert.rejects(garbled.github.pulls({ tab: 'mine', owners: ['dev'], refresh: false, localOf: () => null }), (e: Error) => /gave no JSON/.test(e.message) && e.cause instanceof SyntaxError);
});

test('actions: each runs its gh command on the named repository, and a search after it is fresh', async () => {
  const { calls, github } = fakeGh([
    ['pr ', () => ok('')],
    ['api graphql -f query=query {', () => ok(JSON.stringify({ data: { o0: { __typename: 'User' } } }))],
    ['api graphql', () => ok(JSON.stringify(search('x')))],
  ]);
  const pulls = () => github.pulls({ tab: 'mine', owners: ['dev'], refresh: false, localOf: () => null });
  await pulls();

  assert.equal(await github.action({ pr: PR, action: 'checkout', cwd: '/root/api' }), 'checked out #7');
  assert.equal(await github.action({ pr: PR, action: 'update-branch', cwd: null }), '#7 is up to date with its base');
  assert.equal(await github.action({ pr: PR, action: 'ready', cwd: null }), '#7 is ready for review');
  assert.equal(await github.action({ pr: PR, action: 'draft', cwd: null }), '#7 is a draft again');
  await pulls();

  assert.deepEqual(of(calls, 'pr ').map((c) => [c.args.join(' '), c.cwd]), [
    ['pr checkout 7', '/root/api'],
    ['pr update-branch 7 -R acme/api', '/root'],
    ['pr ready 7 -R acme/api', '/root'],
    ['pr ready --undo 7 -R acme/api', '/root'],
  ]);
  assert.equal(of(calls, 'api graphql -f query=query($q_').length, 2, 'an action changes what the search would show');
});

test('actions: a checkout needs a checkout here; a bad reference or a refusal by gh is an error', async () => {
  const { github } = fakeGh([['pr ready', () => failed('GraphQL: Pull request is already a draft')]]);

  await assert.rejects(github.action({ pr: PR, action: 'checkout', cwd: null }), { code: 'no_checkout' });
  await assert.rejects(github.action({ pr: { owner: 'acme', repo: '../x', number: 7 }, action: 'ready', cwd: null }), { code: 'bad_pr' });
  await assert.rejects(github.action({ pr: PR, action: 'draft', cwd: null }), { code: 'gh_failed', message: 'GraphQL: Pull request is already a draft' });
  await assert.rejects(github.action({ pr: PR, action: 'nope' as 'ready', cwd: null }), { code: 'bad_action' });
});

test('re-run: each failed Actions run once, with only its failed jobs; none failed, nothing runs', async () => {
  const checks = [
    { name: 'test', state: 'FAILURE', link: 'https://github.com/acme/api/actions/runs/11/job/1' },
    { name: 'lint', state: 'FAILURE', link: 'https://github.com/acme/api/actions/runs/11/job/2' },
    { name: 'e2e', state: 'TIMED_OUT', link: 'https://github.com/acme/api/actions/runs/12/job/3' },
  ];
  const { calls, github } = fakeGh([
    ['pr checks', () => ok(JSON.stringify(checks), 1)],
    ['run rerun', () => ok('')],
  ]);

  assert.equal(await github.action({ pr: PR, action: 'rerun-failed', cwd: null }), 're-running 2 failed runs of #7');
  assert.deepEqual(of(calls, 'run rerun').map((c) => c.args.join(' ')), ['run rerun 11 --failed -R acme/api', 'run rerun 12 --failed -R acme/api']);

  const none = fakeGh([['pr checks', () => ok('[]')]]);
  await assert.rejects(none.github.action({ pr: PR, action: 'rerun-failed', cwd: null }), { code: 'nothing_to_rerun' });
  const broken = fakeGh([['pr checks', () => failed('no checks reported on the feat/x branch')]]);
  await assert.rejects(broken.github.action({ pr: PR, action: 'rerun-failed', cwd: null }), { code: 'gh_failed', message: 'no checks reported on the feat/x branch' });
});

test('view: where a pull request comes from and goes; one gh shows without branches is an error', async () => {
  const view = { title: 'T', url: 'https://github.com/acme/api/pull/7', headRefName: 'feat/x', baseRefName: 'main', isCrossRepository: true };
  assert.deepEqual(await fakeGh([['pr view', () => ok(JSON.stringify(view))]]).github.view(PR), { title: 'T', url: view.url, head: 'feat/x', base: 'main', fork: true });
  await assert.rejects(fakeGh([['pr view', () => ok(JSON.stringify({ ...view, headRefName: '' }))]]).github.view(PR), { code: 'gh_failed' });
});

test('for writing: title, description, each commit with its body indented, and the diff', async () => {
  const view = { title: 'T', body: 'B', url: 'u', headRefName: 'feat/x', baseRefName: 'main', commits: [{ messageHeadline: 'one', messageBody: 'why\nand more' }, { messageHeadline: 'two', messageBody: '' }] };
  const { github } = fakeGh([
    ['pr view', () => ok(JSON.stringify(view))],
    ['pr diff', () => ok('diff --git a b\n')],
  ]);

  assert.deepEqual(await github.forWriting(PR), { title: 'T', body: 'B', url: 'u', head: 'feat/x', base: 'main', commits: '- one\n  why\n  and more\n- two', diff: 'diff --git a b\n' });

  const noDiff = fakeGh([
    ['pr view', () => ok(JSON.stringify(view))],
    ['pr diff', () => failed('diff too large')],
  ]);
  await assert.rejects(noDiff.github.forWriting(PR), { code: 'gh_failed', message: 'diff too large' });
});

test('edit: the description goes on stdin, never on the command line; a refusal is an error', async () => {
  const { calls, github } = fakeGh([['pr edit', () => ok('')]]);
  await github.editText(PR, { title: 'New', body: '--body is text here' });

  assert.deepEqual(calls[0], { args: ['pr', 'edit', '7', '-R', 'acme/api', '--title', 'New', '--body-file', '-'], cwd: '/root', input: '--body is text here' });
  await assert.rejects(fakeGh([['pr edit', () => failed('must be a collaborator')]]).github.editText(PR, { title: 'x', body: 'y' }), { code: 'gh_failed' });
});

test("open pull request of a branch: its link, or null when it has none", async () => {
  assert.equal(await fakeGh([['pr list', () => ok('[{"url":"https://github.com/acme/api/pull/3"}]')]]).github.openPrOf({ owner: 'acme', name: 'api', head: 'feat/x' }), 'https://github.com/acme/api/pull/3');
  assert.equal(await fakeGh([['pr list', () => ok('[]')]]).github.openPrOf({ owner: 'acme', name: 'api', head: 'feat/x' }), null);
});

test('create: a draft or not, the description on stdin, and the link gh prints last', async () => {
  const { calls, github } = fakeGh([['pr create', () => ok('Creating pull request for feat/x into main\n\nhttps://github.com/acme/api/pull/9\n')]]);
  const made = { owner: 'acme', name: 'api', base: 'main', head: 'feat/x', title: 'T', body: 'B' };

  assert.equal(await github.create({ ...made, draft: true }), 'https://github.com/acme/api/pull/9');
  await github.create({ ...made, draft: false });

  assert.deepEqual(calls.map((c) => c.args.at(-1)), ['--draft', '-']);
  assert.equal(calls[0]?.input, 'B');
  await assert.rejects(fakeGh([['pr create', () => ok('done\n')]]).github.create({ ...made, draft: false }), { code: 'gh_failed', message: 'gh pr create gave no link' });
  await assert.rejects(fakeGh([['pr create', () => failed('a pull request already exists')]]).github.create({ ...made, draft: false }), { code: 'gh_failed', message: 'a pull request already exists' });
});

test('pulls: how many checks failed of those not skipped, a branch behind its base, and whether your own review is asked', async () => {
  const one = search('x');
  const rollup = {
    state: 'FAILURE',
    contexts: {
      checkRunCount: 9,
      checkRunCountsByState: [{ state: 'FAILURE', count: 1 }, { state: 'TIMED_OUT', count: 1 }, { state: 'SKIPPED', count: 2 }, { state: 'SUCCESS', count: 5 }],
      statusContextCount: 2,
      statusContextCountsByState: [{ state: 'ERROR', count: 1 }, { state: 'SUCCESS', count: 1 }],
    },
  };
  const node = { ...one.data.items.nodes[0]!, mergeStateStatus: 'BEHIND', commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] }, reviewRequests: { nodes: [{ requestedReviewer: {} }, { requestedReviewer: { login: 'me' } }] } };
  const parsed = parseSearch({ data: { ...one.data, items: { issueCount: 2, nodes: [node, one.data.items.nodes[0]] } } }, () => null);
  assert.deepEqual(parsed.items.map((p) => [p.checks, p.failedChecks, p.totalChecks, p.behind, p.asked]), [
    ['failing', 3, 9, true, true],
    ['none', 0, 0, false, false],
  ]);
});
