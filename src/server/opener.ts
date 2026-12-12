// Opens a checkout in the file manager, a terminal or the editor.
import type { OpenApp } from '../shared/api.js';
import { ApiError } from './errors.js';
import { why, type Runner } from './exec.js';

/** The program and its arguments for each app; `GITHOR_TERMINAL` names another terminal app on macOS (iTerm, Warp). */
export function openCommand({ app, dir, platform, env }: { app: OpenApp; dir: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv }): [string, string[]] {
  const editor = env['GITHOR_EDITOR'] || 'code';
  if (app === 'editor') return [editor, [dir]];
  if (platform === 'darwin') return app === 'finder' ? ['open', [dir]] : ['open', ['-a', env['GITHOR_TERMINAL'] || 'Terminal', dir]];
  if (platform === 'win32') return app === 'finder' ? ['explorer', [dir]] : ['wt', ['-d', dir]];
  return app === 'finder' ? ['xdg-open', [dir]] : [env['GITHOR_TERMINAL'] || 'x-terminal-emulator', ['--working-directory', dir]];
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
}
