// What the person picked for the agents and for the text Claude Code writes, kept in the browser and shared by
// every component that shows it.
import { useEffect, useState } from 'preact/hooks';

import type { AgentOptions, Effort } from '../shared/api';

export const MODELS: [string, string][] = [
  ['fable', 'Fable'],
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
];
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface Prefs {
  /** The agents' (review, fixes, conflicts, rebase). */
  model: string;
  effort: Effort;
  /** The review scenario in Claudestrator. */
  scenario: string | null;
  /** Commit messages and pull request texts: one answer, so a quick model does. */
  writer: AgentOptions;
}

const KEY = 'githor-agent-prefs';
const model = (v: unknown, or: string): string => (typeof v === 'string' && MODELS.some(([id]) => id === v) ? v : or);
const effort = (v: unknown, or: Effort): Effort => (EFFORTS.includes(v as Effort) ? (v as Effort) : or);

function load(): Prefs {
  let p: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (v !== null && typeof v === 'object') p = v as Record<string, unknown>;
  } catch {
    /* none kept */
  }
  const w = p['writer'] !== null && typeof p['writer'] === 'object' ? (p['writer'] as Record<string, unknown>) : {};
  return { model: model(p['model'], 'sonnet'), effort: effort(p['effort'], 'medium'), scenario: typeof p['scenario'] === 'string' ? p['scenario'] : null, writer: { model: model(w['model'], 'sonnet'), effort: effort(w['effort'], 'low') } };
}

let current = load();
const listeners = new Set<(p: Prefs) => void>();

export function usePrefs(): [Prefs, (p: Prefs) => void] {
  const [p, setP] = useState(current);
  useEffect(() => {
    listeners.add(setP);
    return () => void listeners.delete(setP);
  }, []);
  const set = (next: Prefs): void => {
    current = next;
    localStorage.setItem(KEY, JSON.stringify(next));
    listeners.forEach((l) => l(next));
  };
  return [p, set];
}
