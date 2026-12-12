// Every program githor runs goes through here: an argument array (never a shell string), a timeout, and an
// environment in which git and gh never wait on a prompt nobody can answer. A program is ended with all it started.
import { spawn, type ChildProcess } from 'node:child_process';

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
  /** Ends the program (and what it started) when aborted. */
  signal?: AbortSignal;
}

export interface Runner {
  run(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult>;
}

/** A program that runs for a while (Claude Code), its output read line by line as it comes. */
export interface Live {
  onLine(fn: (line: string) => void): void;
  /** Called once: the exit code (-1 when it could not start or was killed), and whether its time ran out. */
  onExit(fn: (end: { code: number; timedOut: boolean }) => void): void;
}

export interface SpawnOptions {
  cwd: string;
  timeoutMs: number;
  /** Written to its stdin, which is then closed. */
  input?: string;
  /** Ends it (and what it started) when aborted. */
  signal?: AbortSignal;
}

export interface Spawner {
  spawn(cmd: string, args: readonly string[], opts: SpawnOptions): Live;
}

/** What a program may print before the rest is dropped: git's output for a big repo stays far below it. */
const MAX_OUTPUT = 16 * 1024 * 1024;
/** After SIGTERM, how long a program has to end by itself before SIGKILL. */
const GRACE_MS = 3000;

export const QUIET_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
  LC_ALL: 'C',
};

/** cmd.exe's own characters: each is escaped with `^` so that it reaches the program as written. */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function cmdArgument(arg: string): string {
  // Backslashes before a quote or at the end are doubled, the program's own parser then halves them.
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1');
}

/**
 * How a program is started: as it is, except a `.cmd` or `.bat` on Windows, which Node starts only through cmd.exe;
 * its arguments are then quoted and escaped for cmd.exe, so none of them is read as a command of its own.
 */
export function commandLine({ cmd, args, platform, comspec }: { cmd: string; args: readonly string[]; platform: NodeJS.Platform; comspec?: string | undefined }): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(cmd)) return { file: cmd, args: [...args], verbatim: false };
  const line = [cmd.replace(CMD_META, '^$1'), ...args.map(cmdArgument)].join(' ');
  return { file: comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

function start(cmd: string, args: readonly string[], { cwd, env }: { cwd: string; env?: Readonly<Record<string, string>> | undefined }): ChildProcess {
  const c = commandLine({ cmd, args, platform: process.platform, comspec: process.env['ComSpec'] });
  // Its own process group: it is ended with every program it started (git's ssh, Claude Code's shells).
  return spawn(c.file, c.args, { cwd, env: { ...process.env, ...QUIET_ENV, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsVerbatimArguments: c.verbatim });
}

/** Ends a program and what it started: SIGTERM to its group, SIGKILL if that is not enough. Once. */
function ender(child: ChildProcess): () => void {
  let sent = false;
  const signal = (sig: NodeJS.Signals): void => {
    const pid = child.pid;
    if (pid === undefined) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => undefined);
      return;
    }
    try {
      process.kill(-pid, sig);
    } catch {
      /* ESRCH: the whole group ended already */
    }
  };
  return () => {
    if (sent) return;
    sent = true;
    signal('SIGTERM');
    if (process.platform !== 'win32') setTimeout(() => signal('SIGKILL'), GRACE_MS).unref();
  };
}

export function processRunner(): Runner {
  return {
    run(cmd, args, { cwd, timeoutMs = 30_000, input, env, signal }) {
      return new Promise((resolve) => {
        if (signal?.aborted) return resolve({ code: -1, stdout: '', stderr: 'stopped', timedOut: false });
        const child = start(cmd, args, { cwd, env });
        const end = ender(child);
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let size = 0;
        let timedOut = false;
        const keep = (into: Buffer[]) => (chunk: Buffer) => {
          if (size >= MAX_OUTPUT) return;
          size += chunk.length;
          into.push(chunk);
        };
        child.stdout?.on('data', keep(out));
        child.stderr?.on('data', keep(err));
        const timer = setTimeout(() => {
          timedOut = true;
          end();
        }, timeoutMs);
        signal?.addEventListener('abort', end, { once: true });
        const done = (r: RunResult): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', end);
          resolve(r);
        };
        child.on('error', (e) => done({ code: -1, stdout: '', stderr: e.message, timedOut: false }));
        child.on('close', (code) => done({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut }));
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(input ?? '');
      });
    },
  };
}

export function processSpawner(): Spawner {
  return {
    spawn(cmd, args, { cwd, timeoutMs, input, signal }) {
      const lines: ((l: string) => void)[] = [];
      const exits: ((end: { code: number; timedOut: boolean }) => void)[] = [];
      let ended: { code: number; timedOut: boolean } | null = null;
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined = undefined;
      let end = (): void => undefined;
      const live: Live = {
        onLine: (f) => void lines.push(f),
        onExit: (f) => {
          if (ended) f(ended);
          else exits.push(f);
        },
      };
      const exit = (code: number): void => {
        if (ended) return;
        ended = { code, timedOut };
        clearTimeout(timer);
        signal?.removeEventListener('abort', end);
        exits.forEach((f) => f(ended!));
      };
      if (signal?.aborted) {
        setImmediate(() => exit(-1));
        return live;
      }
      const child = start(cmd, args, { cwd });
      end = ender(child);
      timer = setTimeout(() => {
        timedOut = true;
        end();
      }, timeoutMs);
      signal?.addEventListener('abort', end, { once: true });
      const reader = (): ((chunk: Buffer) => void) => {
        let rest = '';
        return (chunk) => {
          const parts = (rest + chunk.toString('utf8')).split('\n');
          rest = parts.pop() ?? '';
          for (const p of parts) lines.forEach((f) => f(p));
        };
      };
      child.stdout?.on('data', reader());
      child.stderr?.on('data', reader());
      child.on('error', (e) => {
        lines.forEach((f) => f(e.message));
        exit(-1);
      });
      child.on('close', (code) => exit(code ?? -1));
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input ?? '');
      return live;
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
