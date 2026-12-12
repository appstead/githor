// What the page offers for the agents and the server accepts: one list, so a model added here is offered and taken.
import type { Effort } from './api.js';

export const MODELS: readonly { id: string; label: string }[] = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The scenario githor's own library brings for failed checks; used when Claudestrator lists it. */
export const FIX_CHECKS_SCENARIO = 'githor-fix-checks';
