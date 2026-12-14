// githor's server as the page sees it: `fetch` answers each method from the handlers a test gives, and keeps every call.
import type { Method, Methods } from '../../src/shared/api';

export type Handlers = { [M in Method]?: (params: Methods[M]['params']) => Methods[M]['result'] | Promise<Methods[M]['result']> };

export interface Call {
  method: Method;
  params: Record<string, unknown>;
  token: string | null;
}

/** An answer the server refuses with: a code and a message, as `http.ts` sends them. */
export class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export interface Fake {
  calls: Call[];
  /** The calls of one method, their parameters. */
  of: <M extends Method>(method: M) => Methods[M]['params'][];
  set: (more: Handlers) => void;
}

/** A server keeps the person's picks as it is sent them, unless a test says otherwise. */
export function fakeServer(handlers: Handlers = {}): Fake {
  const all: Handlers = { setPrefs: ({ prefs }) => prefs, ...handlers };
  const calls: Call[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = url.replace(/^.*\/api\//, '') as Method;
    const params = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const token = new Headers(init?.headers).get('x-githor-token');
    calls.push({ method, params, token });
    const handler = all[method] as ((p: unknown) => unknown) | undefined;
    const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (!handler) return json(404, { ok: false, code: 'not_found', message: `no ${method} in this test` });
    try {
      return json(200, { ok: true, result: (await handler(params)) ?? null });
    } catch (e) {
      if (e instanceof Refusal) return json(400, { ok: false, code: e.code, message: e.message });
      throw e;
    }
  };
  return {
    calls,
    of: <M extends Method>(method: M) => calls.filter((c) => c.method === method).map((c) => c.params as Methods[M]['params']),
    set: (more) => Object.assign(all, more),
  };
}

/** A promise and the hands that settle it: an answer that arrives when the test says. */
export function later<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}
