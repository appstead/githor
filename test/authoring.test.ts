// Commits and pull requests, on real throwaway repositories; Claude Code and GitHub faked at their edges.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { Authoring, parseFileChanges, type AuthoringDeps } from '../src/server/authoring.js';
import { Checkouts } from '../src/server/checkouts.js';
import { processRunner } from '../src/server/exec.js';
import { git, world, write } from './helpers.js';

test('changes: renames, conflicts, untracked files and the line counts of each', () => {
  const status = ['1 .M N... 100644 100644 100644 a a src/app.ts', '2 R. N... 100644 100644 100644 a a R100 new name.ts', 'old name.ts', 'u UU N... 100644 100644 100644 100644 a b c conf.txt', '? notes/todo.md', ''].join('\0');
  const numstat = ['3\t1\tsrc/app.ts', '0\t0\t', 'old name.ts', 'new name.ts', '-\t-\tconf.txt', ''].join('\0');
  assert.deepEqual(parseFileChanges(status, numstat), [
    { path: 'conf.txt', kind: 'conflicted', staged: true, unstaged: true, adds: null, dels: null },
    { path: 'new name.ts', from: 'old name.ts', kind: 'renamed', staged: true, unstaged: false, adds: 0, dels: 0 },
    { path: 'notes/todo.md', kind: 'untracked', staged: false, unstaged: true, adds: null, dels: null },
    { path: 'src/app.ts', kind: 'modified', staged: false, unstaged: true, adds: 3, dels: 1 },
  ]);
});

interface Fakes {
  prompts: { system: string; prompt: string }[];
  created: unknown[];
  edited: unknown[];
}

/** A checkout `api` whose origin (a bare folder) git reaches as https://github.com/acme/api.git. */
function setup(answer: unknown = { subject: 'feat: add b', body: '' }): { authoring: Authoring; api: string; origin: string; fakes: Fakes } {
  const w = world();
  const api = w.clone('api');
  git(api, 'config', `url.${w.origin}.insteadOf`, 'https://github.com/acme/api.git');
  git(api, 'remote', 'set-url', 'origin', 'https://github.com/acme/api.git');
  const fakes: Fakes = { prompts: [], created: [], edited: [] };
  const github: AuthoringDeps['github'] = {
    forWriting: async () => ({ title: 'old', body: 'Fixes #3', url: 'https://github.com/acme/api/pull/7', head: 'feat/x', base: 'main', commits: '- add b', diff: 'diff --git a/b.txt b/b.txt' }),
    editText: async (pr, t) => void fakes.edited.push({ pr, ...t }),
    openPrOf: async () => null,
    create: async (args) => (fakes.created.push(args), 'https://github.com/acme/api/pull/8'),
  };
  const writer: AuthoringDeps['writer'] = { write: async ({ system, prompt }) => (fakes.prompts.push({ system, prompt }), answer) };
  return { authoring: new Authoring({ checkouts: new Checkouts({ root: w.root, runner: processRunner() }), github, writer }), api, origin: w.origin, fakes };
}

const OPTIONS = { model: 'haiku', effort: 'low' as const };

test('commit: the message is written from the picked files only, in the style of the recent subjects', async () => {
  const { authoring, api, fakes } = setup();
  write(api, 'a.txt', 'one\ntwo\n');
  write(api, 'b.txt', 'new file\n');
  write(api, 'secret.txt', 'not picked\n');
  const files = await authoring.changes('api');
  assert.deepEqual(files.map((f) => [f.path, f.kind, f.adds]), [['a.txt', 'modified', 1], ['b.txt', 'untracked', null], ['secret.txt', 'untracked', null]]);
  assert.deepEqual(await authoring.suggestCommit({ repo: 'api', paths: ['a.txt', 'b.txt'], options: OPTIONS }), { subject: 'feat: add b', body: '' });
  const { prompt } = fakes.prompts[0]!;
  assert.match(prompt, /Branch: main/);
  assert.match(prompt, /- init/, 'the recent subjects');
  assert.match(prompt, /\+two/);
  assert.match(prompt, /new file b\.txt:\nnew file/);
  assert.doesNotMatch(prompt, /not picked/);
  await assert.rejects(() => authoring.suggestCommit({ repo: 'api', paths: ['../etc/passwd'], options: OPTIONS }), { code: 'unknown_path' });
});

test('commit: only the picked files go in, what else was staged stays staged; a push needs confirming', async () => {
  const { authoring, api, origin } = setup();
  write(api, 'a.txt', 'changed\n');
  write(api, 'b.txt', 'b\n');
  write(api, 'staged.txt', 'staged\n');
  git(api, 'add', 'staged.txt');
  await assert.rejects(() => authoring.commit({ repo: 'api', paths: ['a.txt'], message: 'x', push: true, confirmed: false }), { code: 'needs_confirmation' });
  const r = await authoring.commit({ repo: 'api', paths: ['a.txt', 'b.txt'], message: 'feat: a and b\n\nWhy.', push: false, confirmed: false });
  assert.deepEqual(r, { repo: 'api', ok: true, message: 'committed: feat: a and b' });
  assert.equal(git(api, 'log', '-1', '--format=%B').trim(), 'feat: a and b\n\nWhy.');
  assert.deepEqual(git(api, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n'), ['a.txt', 'b.txt']);
  assert.equal(git(api, 'diff', '--cached', '--name-only').trim(), 'staged.txt');

  git(api, 'reset', '-q');
  const pushed = await authoring.commit({ repo: 'api', paths: ['staged.txt'], message: 'chore: staged', push: true, confirmed: true });
  assert.equal(pushed.message, 'committed and pushed: chore: staged');
  assert.equal(git(origin, 'log', '-1', '--format=%s', 'main').trim(), 'chore: staged');
});

test('pull request: its draft reads the commits not in main, follows the template, and creating it pushes the branch', async () => {
  const { authoring, api, origin, fakes } = setup({ title: 'feat: b', body: '## What\nAdds b.' });
  write(api, '.github/pull_request_template.md', '## What\n\n## Testing\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'chore: template');
  git(api, 'push', '-q', 'origin', 'main');
  git(api, 'switch', '-q', '-c', 'feat/b');
  write(api, 'b.txt', 'b\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'feat: add b');

  const plain = await authoring.prDraft({ repo: 'api', branch: 'feat/b', base: null, write: false, options: OPTIONS });
  assert.deepEqual({ ...plain }, { repo: 'api', branch: 'feat/b', base: 'main', commits: 1, existing: null, pushed: false, template: true, title: 'feat: add b', body: '## What\n\n## Testing\n' });
  assert.equal(fakes.prompts.length, 0, 'no Claude Code without write');

  const written = await authoring.prDraft({ repo: 'api', branch: 'feat/b', base: 'main', write: true, options: OPTIONS });
  assert.deepEqual([written.title, written.body], ['feat: b', '## What\nAdds b.']);
  const { prompt } = fakes.prompts[0]!;
  assert.match(prompt, /Pull request: feat\/b into main/);
  assert.match(prompt, /- feat: add b/);
  assert.match(prompt, /template:\n## What/);
  assert.match(prompt, /\+b/);

  await assert.rejects(() => authoring.createPr({ repo: 'api', branch: 'feat/b', base: 'main', title: 't', body: '', draft: true, confirmed: false }), { code: 'needs_confirmation' });
  assert.deepEqual(await authoring.createPr({ repo: 'api', branch: 'feat/b', base: 'main', title: ' feat: b ', body: 'B', draft: true, confirmed: true }), { url: 'https://github.com/acme/api/pull/8' });
  assert.equal(git(origin, 'rev-parse', 'refs/heads/feat/b').trim(), git(api, 'rev-parse', 'feat/b').trim());
  assert.deepEqual(fakes.created, [{ owner: 'acme', name: 'api', base: 'main', head: 'feat/b', title: 'feat: b', body: 'B', draft: true }]);
  assert.equal((await authoring.prDraft({ repo: 'api', branch: 'feat/b', base: null, write: false, options: OPTIONS })).pushed, true);
  await assert.rejects(() => authoring.prDraft({ repo: 'api', branch: 'main', base: null, write: false, options: OPTIONS }), { code: 'same_branch' });
});

test("pull request: its description is written anew next to the old one, and replaced only once confirmed", async () => {
  const { authoring, fakes } = setup({ title: 'feat: b', body: 'Adds b. Fixes #3' });
  const pr = { owner: 'acme', repo: 'api', number: 7 };
  const d = await authoring.describePr({ pr, options: OPTIONS });
  assert.deepEqual(d, { title: 'feat: b', body: 'Adds b. Fixes #3', url: 'https://github.com/acme/api/pull/7', current: { title: 'old', body: 'Fixes #3' } });
  assert.match(fakes.prompts[0]!.prompt, /Its title and description now[\s\S]*Fixes #3/);
  await assert.rejects(() => authoring.updatePr({ pr, title: 'x', body: '', confirmed: false }), { code: 'needs_confirmation' });
  await authoring.updatePr({ pr, title: 'feat: b', body: 'Adds b.', confirmed: true });
  assert.deepEqual(fakes.edited, [{ pr, title: 'feat: b', body: 'Adds b.' }]);
});

test('commit: a file name that looks like a pathspec is taken as written', async () => {
  const { authoring, api } = setup();
  write(api, ':(exclude)x', 'odd\n');
  write(api, 'other.txt', 'other\n');
  await authoring.commit({ repo: 'api', paths: [':(exclude)x'], message: 'odd name', push: false, confirmed: false });
  assert.deepEqual(git(api, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n'), [':(exclude)x']);
  assert.ok(fs.existsSync(path.join(api, 'other.txt')) && git(api, 'status', '--porcelain').includes('other.txt'));
});

test('pull request: with no template, or an empty one, the draft is the commit\'s subject and an empty body', async () => {
  const { authoring, api } = setup();
  write(api, '.github/pull_request_template.md', '  \n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'chore: empty template');
  git(api, 'push', '-q', 'origin', 'main');
  git(api, 'switch', '-q', '-c', 'feat/b');
  write(api, 'b.txt', 'b\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'feat: add b', '-m', 'Because b.');

  const draft = await authoring.prDraft({ repo: 'api', branch: 'feat/b', base: null, write: false, options: OPTIONS });

  assert.deepEqual([draft.template, draft.title, draft.body], [false, 'feat: add b', '']);
});
