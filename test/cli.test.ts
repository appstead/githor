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
