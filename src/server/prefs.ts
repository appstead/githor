// The person's picks (shared/prefs.ts), kept in a file of this user's. Not in the browser: the page's origin is
// 127.0.0.1 and the port githor took this time, a new one at each start, and a browser keeps what a page stores
// per origin, so whatever it stored was gone the next time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { narrowPrefs, type Prefs } from '../shared/prefs.js';

export class PrefsStore {
  readonly #file: string;
  /** One write at a time, in the order asked: the last pick is the one kept. */
  #writing: Promise<void> = Promise.resolve();

  constructor({ file = path.join(os.homedir(), '.githor', 'prefs.json') }: { file?: string } = {}) {
    this.#file = file;
  }

  /** null: none kept yet, or a file that is not JSON (the next pick writes it again). */
  async load(): Promise<Prefs | null> {
    const text = await fs.promises.readFile(this.#file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw new Error(`reading ${this.#file}`, { cause: e });
    });
    if (text === null) return null;
    try {
      return narrowPrefs(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** Written whole: a reader never sees half a file. */
  save(p: Prefs): Promise<void> {
    const write = async (): Promise<void> => {
      await fs.promises.mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      const tmp = `${this.#file}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, `${JSON.stringify(p, null, 2)}\n`, { mode: 0o600 });
      await fs.promises.rename(tmp, this.#file);
    };
    const done = this.#writing.then(write);
    this.#writing = done.catch(() => undefined);
    return done;
  }
}
