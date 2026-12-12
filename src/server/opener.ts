// Opens a checkout in the file manager, a terminal or the editor, and a pull request in the browser.
import type { OpenApp } from '../shared/api.js';
import { ApiError } from './checkouts.js';
import { why, type Runner } from './exec.js';

/** The program and its arguments for each app; `GITHOR_TERMINAL` names another terminal app on macOS (iTerm, Warp). */
export function openCommand({ app, dir, platform, env }: { app: OpenApp; dir: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv }): [string, string[]] {
  const editor = env['GITHOR_EDITOR'] || 'code';
  if (app === 'editor') return [editor, [dir]];
  if (platform === 'darwin') return app === 'finder' ? ['open', [dir]] : ['open', ['-a', env['GITHOR_TERMINAL'] || 'Terminal', dir]];
  if (platform === 'win32') return app === 'finder' ? ['explorer', [dir]] : ['wt', ['-d', dir]];
  return app === 'finder' ? ['xdg-open', [dir]] : [env['GITHOR_TERMINAL'] || 'x-terminal-emulator', ['--working-directory', dir]];
}

/** Only GitHub's pages: a link the page sends never opens anything else. */
export function checkUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ApiError('bad_url', 'not a link');
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com') throw new ApiError('bad_url', 'only github.com links are opened');
  return u.toString();
}

export class Opener {
  readonly #runner: Runner;
  constructor(runner: Runner) {
    this.#runner = runner;
  }

  async open({ app, dir }: { app: OpenApp; dir: string }): Promise<void> {
    const [cmd, args] = openCommand({ app, dir, platform: process.platform, env: process.env });
    const r = await this.#runner.run(cmd, args, { cwd: dir, timeoutMs: 15_000 });
    if (r.code !== 0) throw new ApiError('open_failed', `${cmd}: ${why(r)}`);
  }

  async url(url: string): Promise<void> {
    const safe = checkUrl(url);
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    await this.#runner.run(cmd, [safe], { cwd: process.cwd(), timeoutMs: 15_000 });
  }
}
