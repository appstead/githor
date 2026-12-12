// Throwaway git repositories: a bare "origin" and checkouts of it under a root folder, as githor finds them.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function tmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function write(dir: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

/** A bare origin with `main` (one commit), and the root folder githor reads; `clone` adds a checkout of it there. */
export function world(): { origin: string; root: string; clone: (name: string) => string } {
  const base = tmp('githor-test-');
  const origin = path.join(base, 'origin.git');
  const seed = path.join(base, 'seed');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(base, 'init', '-q', '-b', 'main', seed);
  write(seed, 'a.txt', 'one\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  return {
    origin,
    root,
    clone: (name) => {
      git(root, 'clone', '-q', origin, name);
      const dir = path.join(root, name);
      git(dir, 'config', 'user.name', 't');
      git(dir, 'config', 'user.email', 't@example.com');
      return dir;
    },
  };
}

/** Commits a file on a branch of a checkout and pushes it. */
export function pushCommit({ dir, branch, file, text }: { dir: string; branch: string; file: string; text: string }): void {
  git(dir, 'switch', '-q', branch);
  write(dir, file, text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', `change ${file}`);
  git(dir, 'push', '-q', 'origin', branch);
}
