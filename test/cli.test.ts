// githor started from a terminal: the page opens with the session token, which stdout never shows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { tmp } from './helpers.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

test('start: the browser gets the token in the fragment, stdout only the address', { skip: process.platform === 'win32' }, async () => {
  // A browser opener that writes down what it was asked to open.
  const bin = tmp('githor-bin-');
  const opened = path.join(bin, 'opened');
  for (const name of ['open', 'xdg-open']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  }
  const child = spawn(process.execPath, [CLI, '--root', tmp('githor-root-')], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no line about the browser: ${out}`)), 15_000);
      child.stdout.on('data', (c: Buffer) => {
        out += c.toString();
        if (/opened in your browser|could not open/.test(out)) {
          clearTimeout(t);
          resolve();
        }
      });
    });
    const url = new URL(fs.readFileSync(opened, 'utf8'));
    const token = new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
    assert.ok(token.length >= 20, `a token in the fragment: ${url.toString()}`);
    assert.deepEqual([url.pathname, url.search], ['/', ''], 'none in the path or the query a request carries');
    assert.ok(!out.includes(token), `stdout keeps it to itself: ${out}`);
  } finally {
    child.kill('SIGTERM');
  }
});

interface Ended {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** githor run to its end, or killed after `ms`. */
function run(args: readonly string[], env: Record<string, string | undefined> = {}, ms = 15_000): Promise<Ended> {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
  child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
  const t = setTimeout(() => child.kill('SIGKILL'), ms);
  return new Promise((resolve) => child.on('close', (code) => (clearTimeout(t), resolve({ code, stdout, stderr }))));
}

/** githor started, and the first line it prints that `want` matches. */
function started(args: readonly string[], want: RegExp, opts: { env?: Record<string, string>; stdin?: 'pipe' | 'ignore' } = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...opts.env }, stdio: [opts.stdin ?? 'ignore', 'pipe', 'pipe'] });
  let out = '';
  const line = new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`never printed ${String(want)}: ${out}`)), 15_000);
    child.stdout!.on('data', (c: Buffer) => {
      out += c.toString();
      const hit = out.split('\n').find((l) => want.test(l));
      if (hit) {
        clearTimeout(t);
        resolve(hit);
      }
    });
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { child, line, exited, out: () => out };
}

test('arguments: help says how to use it; a word it does not know, a port that is none or no root is refused', async () => {
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stderr, /githor serve --embed/);

  for (const [args, said] of [
    [['--verbose'], /unknown argument --verbose/],
    [['--port', 'eighty'], /--port needs a port number/],
    [['--port', '70000'], /--port needs a port number/],
    [['--root'], /--root needs a folder/],
    [['--root', path.join(tmp('githor-x-'), 'missing')], /is not a folder/],
  ] as const) {
    const r = await run(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, said);
  }
});

test('--no-open: the whole link with its token is printed, the server answers with it, and SIGTERM ends githor', { skip: process.platform === 'win32' }, async () => {
  const root = tmp('githor-root-');
  const g = started(['serve', '--no-open', '--port', '0'], /#token=/, { env: { GITHOR_ROOT: root } });
  try {
    const url = new URL(await g.line);
    assert.match(g.out(), new RegExp(`githor: ${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'the root from GITHOR_ROOT');
    const token = new URLSearchParams(url.hash.slice(1)).get('token')!;
    const res = await fetch(new URL('/api/overview', url), { method: 'POST', headers: { 'content-type': 'application/json', 'x-githor-token': token }, body: '{}' });
    const reply = (await res.json()) as { ok: boolean; result: { root: string; version: string } };
    assert.deepEqual([reply.ok, reply.result.root], [true, root]);
    assert.match(reply.result.version, /^\d+\.\d+\.\d+/);
    const page = await fetch(new URL('/', url));
    assert.equal(page.status, 200);

    g.child.kill('SIGTERM');
    g.child.kill('SIGTERM');
    assert.equal(await g.exited, 0);
  } finally {
    g.child.kill('SIGKILL');
  }
});

test('--embed: one JSON line with the port and the token, and githor ends when its host closes stdin', { skip: process.platform === 'win32' }, async () => {
  const g = started(['serve', '--embed', '--root', tmp('githor-root-')], /^\{/, { stdin: 'pipe' });
  try {
    const { port, token } = JSON.parse(await g.line) as { port: number; token: string };
    assert.ok(port > 0 && token.length >= 20);
    const res = await fetch(`http://127.0.0.1:${port}/api/runs`, { method: 'POST', headers: { 'x-githor-token': token }, body: '{}' });
    assert.equal(res.status, 200);

    g.child.stdin!.end();
    assert.equal(await g.exited, 0);
  } finally {
    g.child.kill('SIGKILL');
  }
});

test('start: a browser that cannot be opened leaves the whole link on stdout, to open by hand', { skip: process.platform === 'win32' }, async () => {
  const bin = tmp('githor-bin-');
  for (const name of ['open', 'xdg-open']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  const g = started(['--root', tmp('githor-root-')], /could not open a browser|opened in your browser/, { env: { PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` } });
  try {
    assert.match(await g.line, /^could not open a browser: open http:\/\/127\.0\.0\.1:\d+\/#token=.{20,}$/);
  } finally {
    g.child.kill('SIGTERM');
  }
});

test('start: a port already taken ends githor with why', async () => {
  const net = await import('node:net');
  const taken = net.createServer();
  await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
  try {
    const port = (taken.address() as { port: number }).port;
    const r = await run(['--no-open', '--port', String(port), '--root', tmp('githor-root-')]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^githor: .*EADDRINUSE/m);
  } finally {
    taken.close();
  }
});
