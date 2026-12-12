// The local server answers only its own page: the session token, and a Host header of its own address.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import type { Handlers } from '../src/server/api.js';
import { ApiError } from '../src/server/errors.js';
import { serve } from '../src/server/http.js';
import { tmp, write } from './helpers.js';

function request({ port, path, method = 'POST', headers = {}, body = '{}' }: { port: number; path: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? body : undefined);
  });
}

test('http: the token, the Host header and the method decide; failures come back as codes', async () => {
  const ui = tmp('githor-ui-');
  write(ui, 'index.html', '<!doctype html>');
  const handlers = {
    overview: async () => ({ root: '/r', version: '1', tools: { git: true, gh: { ok: true, user: 'u' }, claude: true, claudestrator: null } }),
    branches: async () => {
      throw new ApiError('no_repo', 'x is not a repository');
    },
  } as unknown as Handlers;
  const s = await serve({ handlers, uiDir: ui, token: 'secret-token', port: 0, log: () => undefined });
  try {
    const t = { 'x-githor-token': 'secret-token' };
    assert.equal((await request({ port: s.port, path: '/api/overview' })).status, 403, 'no token');
    assert.equal((await request({ port: s.port, path: '/api/overview', headers: { 'x-githor-token': 'secret-tokem' } })).status, 403, 'a wrong one');
    assert.equal((await request({ port: s.port, path: '/api/overview', headers: { ...t, host: `evil.example:${s.port}` } })).status, 421, 'a rebound name');
    assert.deepEqual(JSON.parse((await request({ port: s.port, path: '/api/overview', headers: t })).text).result.root, '/r');
    assert.deepEqual(JSON.parse((await request({ port: s.port, path: '/api/branches', headers: t })).text), { ok: false, code: 'no_repo', message: 'x is not a repository' });
    assert.equal(JSON.parse((await request({ port: s.port, path: '/api/toString', headers: t })).text).code, 'no_method', 'only its own methods, not the prototype');
    const page = await request({ port: s.port, path: '/', method: 'GET' });
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
    assert.equal((await request({ port: s.port, path: '/../package.json', method: 'GET' })).status, 404);
  } finally {
    await s.close();
  }
});

test('http: a request any page or process can send (`//`, a token of other bytes) is refused, and the server goes on', async () => {
  const ui = tmp('githor-ui-');
  write(ui, 'index.html', '<!doctype html>');
  const handlers = { overview: async () => ({ root: '/r', version: '1', tools: { git: true, gh: { ok: true, user: 'u' }, claude: true, claudestrator: null } }) } as unknown as Handlers;
  const s = await serve({ handlers, uiDir: ui, token: 'secret-token', port: 0, log: () => undefined });
  try {
    assert.equal((await request({ port: s.port, path: '//', method: 'GET' })).status, 400);
    assert.equal((await request({ port: s.port, path: '/api/overview', headers: { 'x-githor-token': 'secret-tokeñ' } })).status, 403, 'as many characters, more bytes');
    assert.equal((await request({ port: s.port, path: '/api/overview', headers: { 'x-githor-token': 'secret-token' } })).status, 200, 'still serving');
  } finally {
    await s.close();
  }
});
