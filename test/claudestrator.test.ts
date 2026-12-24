// Claudestrator through its command line: where githor finds it, and what each command it runs is asked and answered.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { Claudestrator, findClaudestrator } from '../src/server/claudestrator.js';
import type { RunOptions, RunResult, Runner } from '../src/server/exec.js';
import { tmp } from './helpers.js';

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false });

function program(dir: string, name = 'claudestrator'): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  return file;
}

test('find: CLAUDESTRATOR_CLI first, then PATH; a root with .claudestrator/ is its workspace', { skip: process.platform === 'win32' }, async () => {
  const base = tmp('githor-cs-');
  const given = program(fs.mkdtempSync(path.join(base, 'given-')));
  const onPath = program(fs.mkdtempSync(path.join(base, 'path-')));
  const notRunnable = path.join(fs.mkdtempSync(path.join(base, 'plain-')), 'claudestrator');
  fs.writeFileSync(notRunnable, 'x', { mode: 0o644 });
  const root = fs.mkdtempSync(path.join(base, 'root-'));
  const PATH = [path.dirname(notRunnable), path.dirname(onPath)].join(path.delimiter);

  assert.deepEqual(await findClaudestrator({ env: { CLAUDESTRATOR_CLI: given, PATH }, root }), { command: given, workspace: null });
  assert.deepEqual(await findClaudestrator({ env: { PATH }, root }), { command: onPath, workspace: null }, 'a file that cannot run is passed over');
  fs.mkdirSync(path.join(root, '.claudestrator'));
  assert.deepEqual(await findClaudestrator({ env: { PATH }, root }), { command: onPath, workspace: root });
});

test("find: nowhere on PATH or in the launcher's place, there is none", { skip: process.platform === 'win32' }, async () => {
  const home = process.env['HOME'];
  process.env['HOME'] = tmp('githor-home-');
  try {
    assert.equal(await findClaudestrator({ env: { PATH: tmp('githor-empty-') }, root: tmp('githor-root-') }), null);
    const launcher = path.join(process.env['HOME'], '.local', 'bin');
    fs.mkdirSync(launcher, { recursive: true });
    const found = await findClaudestrator({ env: {}, root: '/' });
    assert.equal(found, null, 'the folder alone is not it');
    const own = program(launcher);
    assert.equal((await findClaudestrator({ env: {}, root: '/' }))?.command, own);
  } finally {
    process.env['HOME'] = home;
  }
});

function fake(answer: (args: readonly string[]) => RunResult, workspace: string | null = '/ws') {
  const calls: { cmd: string; args: string[]; opts: RunOptions }[] = [];
  const runner: Runner = { run: async (cmd, args, opts) => (calls.push({ cmd, args: [...args], opts }), answer(args)) };
  return { calls, cs: new Claudestrator({ cli: { command: '/bin/claudestrator', workspace }, runner, cwd: '/root' }) };
}

test('claudestrator: each command names the workspace and asks for JSON; the last line printed is the answer', async () => {
  const { calls, cs } = fake((args) => {
    if (args[0] === 'scenarios') return ok('loading library…\n[{"id":"pr-review","label":"PR review"}]\n');
    if (args[0] === 'start') return ok('{"taskId":"t-1","created":true}');
    if (args[0] === 'tasks') return ok('[{"taskId":"t-1","state":"waiting","status":"Approve","title":"Add it","branch":"feat/x","repos":["api"]},{"taskId":"t-2","state":"queued"}]');
    return ok('{}');
  });

  assert.deepEqual(await cs.scenarios(), [{ id: 'pr-review', label: 'PR review', description: '' }]);
  assert.deepEqual(await cs.start({ url: 'https://github.com/acme/api/pull/7', scenario: 'pr-review' }), { taskId: 't-1', skipped: null, created: true });
  assert.deepEqual([...(await cs.tasks()).entries()], [
    ['t-1', { state: 'waiting', status: 'Approve', title: 'Add it', branch: 'feat/x', repos: ['api'] }],
    ['t-2', { state: 'running', status: '', title: '', branch: '', repos: [] }],
  ]);
  await cs.stop('t-1');

  assert.deepEqual(calls.map((c) => c.args), [
    ['scenarios', '--workspace', '/ws', '--json'],
    ['start', 'https://github.com/acme/api/pull/7', '--scenario', 'pr-review', '--once', '--workspace', '/ws', '--json'],
    ['tasks', '--workspace', '/ws', '--json'],
    ['stop', 't-1', '--workspace', '/ws', '--json'],
  ]);
  assert.ok(calls.every((c) => c.cmd === '/bin/claudestrator' && c.opts.cwd === '/root' && c.opts.timeoutMs === 60_000));
  assert.equal(cs.cli.command, '/bin/claudestrator');
});

test('claudestrator: with no workspace of its own it finds one itself; a failure names the command, and no JSON is an error', async () => {
  const { calls, cs } = fake(() => ok('[]'), null);
  await cs.tasks();
  assert.deepEqual(calls[0]?.args, ['tasks', '--json']);

  const refused = fake(() => ({ code: 2, stdout: '', stderr: 'no such scenario: x', timedOut: false })).cs;
  await assert.rejects(refused.start({ url: 'u', scenario: 'x' }), { code: 'claudestrator_failed', message: 'claudestrator start: no such scenario: x' });

  const garbled = fake(() => ok('Usage: claudestrator <command>')).cs;
  await assert.rejects(garbled.scenarios(), (e: Error) => e.message === 'claudestrator scenarios gave no JSON' && e.cause instanceof SyntaxError);
});
