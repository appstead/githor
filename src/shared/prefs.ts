// What the person picked for the agents and for the text Claude Code writes. The server keeps them and the page shows
// them: both read them through `narrowPrefs`.
import { EFFORTS, MODELS } from './agents.js';
import type { AgentOptions, Effort } from './api.js';

export interface Prefs {
  /** The agents' (review, fixes, conflicts, rebase). */
  model: string;
  effort: Effort;
  /** The review scenario in Claudestrator. */
  scenario: string | null;
  /** Commit messages and pull request texts: one answer, so a quick model does. */
  writer: AgentOptions;
}

const model = (v: unknown, or: string): string => (typeof v === 'string' && MODELS.some((m) => m.id === v) ? v : or);
const effort = (v: unknown, or: Effort): Effort => (EFFORTS.includes(v as Effort) ? (v as Effort) : or);
const o = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Whatever was kept, as prefs: a value of another type, or one no longer offered, reads as its default, field by field. */
export function narrowPrefs(v: unknown): Prefs {
  const p = o(v);
  const w = o(p['writer']);
  const scenario = p['scenario'];
  return {
    model: model(p['model'], 'sonnet'),
    effort: effort(p['effort'], 'medium'),
    scenario: typeof scenario === 'string' && scenario.length > 0 && scenario.length <= 100 ? scenario : null,
    writer: { model: model(w['model'], 'sonnet'), effort: effort(w['effort'], 'low') },
  };
}
