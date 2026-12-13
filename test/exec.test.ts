// The process runner: a program that runs too long or is stopped ends with everything it started.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { commandLine, processRunner, processSpawner } from '../src/server/exec.js';
import { tmp } from './helpers.js';

/** A node program that starts a child which sleeps on, writes the child's pid to `file`, and sleeps itself. */
function parentOfSleeper(file: string): string[] {
  const child = "setInterval(() => {}, 1000)";
  return ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(file)}, String(c.pid)); setInterval(() => {}, 1000);`];
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (!alive(pid)) return true;
    await new Promise((res) => setTimeout(res, 50));
  }
  return false;
}

async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 100; i++) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (text) return Number(text);
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('the child never started');
}

test('spawner: out of time, a program ends as timed out, and so does what it started', { skip: process.platform === 'win32' }, async () => {
  const file = path.join(tmp('githor-exec-'), 'pid');
  const live = processSpawner().spawn(process.execPath, parentOfSleeper(file), { cwd: process.cwd(), timeoutMs: 500 });
  const end = await new Promise<{ code: number; timedOut: boolean }>((resolve) => live.onExit(resolve));
  assert.equal(end.timedOut, true);
  assert.ok(await gone(await pidIn(file)), "the program's own child is ended too");
});

test('spawner: the prompt arrives on stdin; a stopped run ends what it started', { skip: process.platform === 'win32' }, async () => {
  const echo = processSpawner().spawn(process.execPath, ['-e', "process.stdin.pipe(process.stdout)"], { cwd: process.cwd(), timeoutMs: 10_000, input: 'hello\nthere\n' });
  const lines: string[] = [];
  echo.onLine((l) => lines.push(l));
  await new Promise((resolve) => echo.onExit(resolve));
  assert.deepEqual(lines, ['hello', 'there']);

  const file = path.join(tmp('githor-exec-'), 'pid');
  const stop = new AbortController();
  const live = processSpawner().spawn(process.execPath, parentOfSleeper(file), { cwd: process.cwd(), timeoutMs: 60_000, signal: stop.signal });
  const pid = await pidIn(file);
  stop.abort();
  const end = await new Promise<{ code: number; timedOut: boolean }>((resolve) => live.onExit(resolve));
  assert.deepEqual([end.code, end.timedOut], [-1, false]);
  assert.ok(await gone(pid));
});

test('runner: a stopped command ends at once, and one asked after the stop never starts', { skip: process.platform === 'win32' }, async () => {
  const stop = new AbortController();
  const running = processRunner().run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: process.cwd(), timeoutMs: 60_000, signal: stop.signal });
  stop.abort();
  assert.equal((await running).code, -1);
  const later = await processRunner().run(process.execPath, ['-e', 'require("fs").writeFileSync("never", "")'], { cwd: tmp('githor-exec-'), signal: stop.signal });
  assert.deepEqual([later.code, later.stderr], [-1, 'stopped']);
});

test('windows: a .cmd starts through cmd.exe with every argument quoted and escaped; other programs as they are', () => {
  const c = commandLine({ cmd: 'C:\\bin\\claudestrator.cmd', args: ['start', 'https://github.com/a/b/pull/1', 'x & calc'], platform: 'win32', comspec: 'C:\\Windows\\system32\\cmd.exe' });
  assert.equal(c.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(c.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(c.args[3], '"C:\\bin\\claudestrator.cmd ^"start^" ^"https://github.com/a/b/pull/1^" ^"x^ ^&^ calc^""');
  assert.equal(c.verbatim, true);
  assert.deepEqual(commandLine({ cmd: 'git', args: ['status'], platform: 'win32' }), { file: 'git', args: ['status'], verbatim: false });
  assert.deepEqual(commandLine({ cmd: 'claudestrator.cmd', args: ['tasks'], platform: 'linux' }), { file: 'claudestrator.cmd', args: ['tasks'], verbatim: false });
});

test('runner: out of time, a command ends as timed out with what it printed; one that is not there ends with why', { skip: process.platform === 'win32' }, async () => {
  const slow = await processRunner().run(process.execPath, ['-e', 'process.stdout.write("so far"); setInterval(() => {}, 1000)'], { cwd: process.cwd(), timeoutMs: 300 });
  assert.deepEqual([slow.code, slow.timedOut, slow.stdout], [-1, true, 'so far']);

  const missing = await processRunner().run('githor-no-such-program', [], { cwd: process.cwd() });
  assert.deepEqual([missing.code, missing.timedOut], [-1, false]);
  assert.match(missing.stderr, /ENOENT/);
});

test('spawner: a program that is not there ends with why on its log; one stopped before it starts never starts', async () => {
  const missing = processSpawner().spawn('githor-no-such-program', [], { cwd: process.cwd(), timeoutMs: 10_000 });
  const lines: string[] = [];
  missing.onLine((l) => lines.push(l));
  assert.deepEqual(await new Promise((resolve) => missing.onExit(resolve)), { code: -1, timedOut: false });
  assert.match(lines.join('\n'), /ENOENT/);

  const stop = new AbortController();
  stop.abort();
  const dir = tmp('githor-exec-');
  const never = processSpawner().spawn(process.execPath, ['-e', 'require("fs").writeFileSync("ran", "")'], { cwd: dir, timeoutMs: 10_000, signal: stop.signal });
  assert.deepEqual(await new Promise((resolve) => never.onExit(resolve)), { code: -1, timedOut: false });
  assert.ok(!fs.existsSync(path.join(dir, 'ran')));
  assert.deepEqual(await new Promise((resolve) => never.onExit(resolve)), { code: -1, timedOut: false }, 'asked after it ended, told at once');
});
