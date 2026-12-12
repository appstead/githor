// Text written by Claude Code in one answer: a commit message, a pull request's title and description. No tools, no
// settings, no MCP servers, no saved session: the prompt (on stdin) holds all it reads, and the answer is JSON of the
// schema asked for. A call costs a fraction of a cent, not the agent's whole system prompt.
import type { AgentOptions, CommitMessage, PrText } from '../shared/api.js';
import { ApiError } from './checkouts.js';
import { checkOptions } from './claude.js';
import { why, type Runner } from './exec.js';

/** How much of a diff is given: a commit's message needs the gist, not every line of a generated file. */
export const DIFF_KEEP = 80_000;

/** The start of a long text, and a line that says how much was left out. */
export function clip(text: string, keep: number): string {
  if (text.length <= keep) return text;
  const cut = text.lastIndexOf('\n', keep);
  const at = cut > keep / 2 ? cut : keep;
  return `${text.slice(0, at)}\n… (${text.length - at} more characters left out)`;
}

export function writerArgs({ system, schema, options }: { system: string; schema: object; options: AgentOptions }): string[] {
  return [
    '-p',
    '--model', options.model,
    '--effort', options.effort,
    '--tools', '',
    '--setting-sources', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--no-session-persistence',
    '--system-prompt', system,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
  ];
}

/** The answer of `--output-format json`: its structured output, or why there is none. */
export function parseAnswer(stdout: string): unknown {
  let v: unknown;
  try {
    v = JSON.parse(stdout);
  } catch {
    throw new ApiError('ai_failed', `Claude Code gave no answer: ${stdout.trim().split('\n').pop() ?? ''}`.trim());
  }
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  if (o['is_error'] === true) throw new ApiError('ai_failed', `Claude Code: ${typeof o['result'] === 'string' ? o['result'] : 'failed'}`);
  if (o['structured_output'] !== undefined) return o['structured_output'];
  // An older Claude Code puts the JSON in the result's text.
  if (typeof o['result'] === 'string') {
    try {
      return JSON.parse(o['result']) as unknown;
    } catch {
      /* not JSON either */
    }
  }
  throw new ApiError('ai_failed', 'Claude Code answered without the text asked for');
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function parseCommitMessage(v: unknown): CommitMessage {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const subject = text(o['subject'], 200).split('\n')[0] ?? '';
  if (!subject) throw new ApiError('ai_failed', 'Claude Code wrote no subject');
  return { subject, body: text(o['body'], 5000) };
}

export function parsePrText(v: unknown): PrText {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const title = text(o['title'], 250).split('\n')[0] ?? '';
  if (!title) throw new ApiError('ai_failed', 'Claude Code wrote no title');
  return { title, body: text(o['body'], 60_000) };
}

export const COMMIT_SCHEMA = { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'], additionalProperties: false };
export const PR_SCHEMA = { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'], additionalProperties: false };

export interface WriterDeps {
  runner: Runner;
  /** The `claude` command. */
  claude: string;
}

export class Writer {
  readonly #d: WriterDeps;

  constructor(deps: WriterDeps) {
    this.#d = deps;
  }

  async write({ cwd, system, prompt, schema, options }: { cwd: string; system: string; prompt: string; schema: object; options: AgentOptions }): Promise<unknown> {
    checkOptions(options);
    const r = await this.#d.runner.run(this.#d.claude, writerArgs({ system, schema, options }), { cwd, input: prompt, timeoutMs: 240_000 });
    if (r.timedOut) throw new ApiError('ai_failed', 'Claude Code took more than 4 minutes: try a faster model or a lower effort');
    if (r.code !== 0 && !r.stdout.trim()) throw new ApiError('ai_failed', `Claude Code: ${why(r)}`);
    return parseAnswer(r.stdout);
  }
}
