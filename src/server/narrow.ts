// Data from outside (JSON of gh, claudestrator, Claude Code, the page) narrowed field by field: a value of another
// type reads as empty, never as a throw.

export const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
