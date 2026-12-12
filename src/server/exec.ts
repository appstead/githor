// Every program githor runs goes through a Runner: an argument array (never a shell string), a timeout, and an
// environment in which git and gh never wait on a prompt nobody can answer.
import { spawn } from 'node:child_process';

export interface RunResult {
  /** The exit code; -1 when it could not start or was killed. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  /** Default 30 s. */
  timeoutMs?: number;
  input?: string;
  env?: Readonly<Record<string, string>>;
}

export interface Runner {
  run(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult>;
}

/** What a program may print before the rest is dropped: git's output for a big repo stays far below it. */
const MAX_OUTPUT = 16 * 1024 * 1024;

export const QUIET_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
  LC_ALL: 'C',
};

export function processRunner(): Runner {
  return {
    run(cmd, args, { cwd, timeoutMs = 30_000, input, env }) {
      return new Promise((resolve) => {
        const child = spawn(cmd, args, { cwd, env: { ...process.env, ...QUIET_ENV, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let size = 0;
        let timedOut = false;
        const keep = (into: Buffer[]) => (chunk: Buffer) => {
          if (size >= MAX_OUTPUT) return;
          size += chunk.length;
          into.push(chunk);
        };
        child.stdout.on('data', keep(out));
        child.stderr.on('data', keep(err));
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 2000).unref();
        }, timeoutMs);
        child.on('error', (e) => {
          clearTimeout(timer);
          resolve({ code: -1, stdout: '', stderr: e.message, timedOut: false });
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut });
        });
        child.stdin.on('error', () => undefined);
        child.stdin.end(input ?? '');
      });
    },
  };
}

/** Runs at most `n` of the functions it is given at once; the rest wait their turn, in order. */
export function limit(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = (): void => {
    if (active >= n) return;
    const start = waiting.shift();
    if (start) start();
  };
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        active++;
        fn().then(resolve, reject).finally(() => {
          active--;
          next();
        });
      });
      next();
    });
}

/** One write at a time per key (a repository): two never race on its `.git/index.lock`. */
export class KeyedQueue {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#tails.get(key) ?? Promise.resolve();
    const result = prev.then(fn, fn);
    const tail = result.catch(() => undefined);
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return result;
  }
}

/** The first line of what a failed program said, for a message: stderr, else stdout. */
export function why(r: RunResult): string {
  if (r.timedOut) return 'timed out';
  const text = (r.stderr.trim() || r.stdout.trim()).split('\n').map((l) => l.replace(/^(fatal|error): /, '').trim()).find(Boolean);
  return text ?? `exit code ${r.code}`;
}
