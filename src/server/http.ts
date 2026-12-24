// The local server: the page's files, and `POST /api/<method>` with the session token. 127.0.0.1 only, and a Host
// header of that address, so another site in the browser can neither reach it nor rebind a name to it.
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import type { Method, News, Reply } from '../shared/api.js';
import type { Handlers } from './api.js';
import { ApiError } from './errors.js';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.map': 'application/json', '.woff2': 'font/woff2' };
const MAX_BODY = 1024 * 1024;
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; base-uri 'none'; form-action 'none'";

export interface ServeArgs {
  handlers: Handlers;
  uiDir: string;
  token: string;
  /** What Claudestrator asks for its side rail and Home; null: nothing to say. */
  news: () => Promise<News | null>;
  /** 0: any free port. */
  port: number;
  log: (line: string) => void;
}

/** Compared as bytes: a header of other characters may have as many characters and more bytes. */
function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function body(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ApiError('too_large', 'request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown) : {});
      } catch {
        reject(new ApiError('bad_json', 'the request is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function serve({ handlers, uiDir, token, port, log, news }: ServeArgs): Promise<{ port: number; close: () => Promise<void> }> {
  // Whatever a request makes fail is answered and logged: a page anywhere can send one, and it never ends the process.
  const server = http.createServer((req, res) => {
    answer(req, res).catch((e: unknown) => {
      log(`githor.http ${req.method ?? ''}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (res.headersSent) res.destroy();
      else send(res, 500, 'text/plain', 'something went wrong');
    });
  });
  let bound = 0;

  const send = (res: http.ServerResponse, status: number, type: string, data: string | Buffer, extra: Record<string, string> = {}): void => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra });
    res.end(data);
  };

  async function answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${bound}` && host !== `localhost:${bound}`) return send(res, 421, 'text/plain', 'wrong host');
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      return send(res, 400, 'text/plain', 'bad request');
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'POST only');
      const method = url.pathname.slice(5) as Method;
      if (!sameToken(String(req.headers['x-githor-token'] ?? ''), token)) return send(res, 403, 'text/plain', 'no token');
      const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
      let reply: Reply<Method>;
      if (!handler) reply = { ok: false, code: 'no_method', message: `no method ${method}` };
      else {
        try {
          reply = { ok: true, result: await handler(await body(req)) };
        } catch (e) {
          if (e instanceof ApiError) reply = { ok: false, code: e.code, message: e.message };
          else {
            log(`githor.api ${method}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
            reply = { ok: false, code: 'internal', message: e instanceof Error ? e.message : 'something went wrong' };
          }
        }
      }
      return send(res, 200, 'application/json', JSON.stringify(reply));
    }
    if (req.method !== 'GET') return send(res, 405, 'text/plain', 'GET only');
    if (url.pathname === '/claudestrator/news') {
      if (!sameToken(String(req.headers['x-claudestrator-token'] ?? ''), token)) return send(res, 403, 'text/plain', 'no token');
      return send(res, 200, 'application/json', JSON.stringify(await news()));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[a-z0-9.-]+$/.test(file) || !TYPES[path.extname(file)]) return send(res, 404, 'text/plain', 'not found');
    const data = await fs.promises.readFile(path.join(uiDir, file)).catch(() => null);
    if (!data) return send(res, 404, 'text/plain', 'not found');
    send(res, 200, TYPES[path.extname(file)]!, data, file === 'index.html' ? { 'content-security-policy': CSP } : {});
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      bound = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ port: bound, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}
