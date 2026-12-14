// What the person picked (shared/prefs.ts), shared by every component that shows it. githor's server keeps them:
// the page gets them with the overview (`adoptPrefs`) and sends each change back.
import { useEffect, useState } from 'preact/hooks';

import { narrowPrefs, type Prefs } from '../shared/prefs';
import { call } from './api';
import { toast } from './components';

export type { Prefs } from '../shared/prefs';

/** Where this browser kept them before the server did: read once, to bring them over. */
const OLD_KEY = 'githor-agent-prefs';

function kept(): unknown {
  try {
    return JSON.parse(localStorage.getItem(OLD_KEY) ?? '{}');
  } catch {
    return {};
  }
}

let current = narrowPrefs(kept());
const listeners = new Set<(p: Prefs) => void>();
/** One save at a time, in the order picked: the server keeps the last. */
let saving: Promise<unknown> = Promise.resolve();

function show(next: Prefs): void {
  current = next;
  listeners.forEach((l) => l(next));
}

function save(p: Prefs): Promise<boolean> {
  const done = saving.then(() => call('setPrefs', { prefs: p })).then(
    () => true,
    (e: unknown) => (toast('bad', `Your choice is not kept: ${e instanceof Error ? e.message : String(e)}`), false)
  );
  saving = done;
  return done;
}

/** The server's prefs, before anything shows them. It has none yet: this browser's go there, and leave it. */
export function adoptPrefs(fromServer: Prefs | null): void {
  if (fromServer) {
    localStorage.removeItem(OLD_KEY);
    return show(fromServer);
  }
  if (localStorage.getItem(OLD_KEY) === null) return;
  void save(current).then((ok) => ok && localStorage.removeItem(OLD_KEY));
}

export function usePrefs(): [Prefs, (p: Prefs) => void] {
  const [p, setP] = useState(current);
  useEffect(() => {
    listeners.add(setP);
    return () => void listeners.delete(setP);
  }, []);
  const set = (next: Prefs): void => {
    show(next);
    void save(next);
  };
  return [p, set];
}
