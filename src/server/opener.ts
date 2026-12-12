// Opens a checkout in the file manager, a terminal or the editor.
import type { OpenApp } from '../shared/api.js';
import { ApiError } from './errors.js';
import { why, type Runner } from './exec.js';

/**
 * The program and its arguments for each app; `GITHOR_TERMINAL` names another terminal app on macOS (iTerm, Warp).
 * On Windows the editor is VS Code's `code.cmd`: a bare `code` is no program there.
 */
export function openCommand({ app, dir, platform, env }: { app: OpenApp; dir: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv }): [string, string[]] {
  const editor = env['GITHOR_EDITOR'] || (platform === 'win32' ? 'code.cmd' : 'code');
  if (app === 'editor') return [editor, [dir]];
  if (platform === 'darwin') return app === 'finder' ? ['open', [dir]] : ['open', ['-a', env['GITHOR_TERMINAL'] || 'Terminal', dir]];
  if (platform === 'win32') return app === 'finder' ? ['explorer', [dir]] : ['wt', ['-d', dir]];
  return app === 'finder' ? ['xdg-open', [dir]] : [env['GITHOR_TERMINAL'] || 'x-terminal-emulator', ['--working-directory', dir]];
}

export class Opener {
  readonly #runner: Runner;
  readonly #platform: NodeJS.Platform;
  readonly #env: NodeJS.ProcessEnv;

  constructor(runner: Runner, { platform = process.platform, env = process.env }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}) {
    this.#runner = runner;
    this.#platform = platform;
    this.#env = env;
  }

  async open({ app, dir }: { app: OpenApp; dir: string }): Promise<void> {
    const [cmd, args] = openCommand({ app, dir, platform: this.#platform, env: this.#env });
    const r = await this.#runner.run(cmd, args, { cwd: dir, timeoutMs: 15_000 });
    // explorer exits with 1 after it opened the folder all the same.
    if (r.code !== 0 && !(cmd === 'explorer' && r.code === 1)) throw new ApiError('open_failed', `${cmd}: ${why(r)}`);
  }
}
