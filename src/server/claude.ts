// Claude Code run by githor itself (`claude -p`), its stream-json read into lines a person can follow.
import { EFFORTS, MODELS } from '../shared/agents.js';
import type { AgentOptions } from '../shared/api.js';
import { obj } from './narrow.js';

export function checkOptions(o: AgentOptions): AgentOptions {
  if (!MODELS.some((m) => m.id === o.model) || !EFFORTS.includes(o.effort)) throw new Error(`unknown model or effort: ${o.model}, ${o.effort}`);
  return o;
}

/** Tools of an agent that only reads (a review). No agent runs commands: what it needs of git, githor gives it. */
export const READ_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob'];
/** And of one that changes files in its worktree: githor commits and pushes, never the agent. */
export const EDIT_TOOLS: readonly string[] = [...READ_TOOLS, 'Edit', 'Write'];

/** The prompt goes to stdin: a long one (logs of failed checks) would not fit in an argument, and `ps` would show it. */
export function claudeArgs({ options, tools }: { options: AgentOptions; tools: readonly string[] }): string[] {
  const list = tools.join(',');
  return [
    '-p',
    '--model', options.model,
    '--effort', options.effort,
    '--output-format', 'stream-json',
    '--verbose',
    // Exactly these tools, and nothing of the folder's own settings, hooks or MCP servers: a pull request's
    // `.claude/` or `.mcp.json` runs nothing on this machine.
    '--tools', list,
    ...(list ? ['--allowedTools', list] : []),
    '--restricted',
    '--setting-sources', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--no-session-persistence',
    '--permission-mode', tools.includes('Edit') ? 'acceptEdits' : 'dontAsk',
  ];
}

function toolLine(input: Record<string, unknown>): string {
  const first = ['command', 'file_path', 'pattern', 'path'].map((k) => input[k]).find((v) => typeof v === 'string');
  return typeof first === 'string' ? first.split('\n')[0]!.slice(0, 160) : '';
}

/** One line of stream-json, as lines of the log; what is not JSON is kept as it is (an error Claude Code printed). */
export function readable(line: string): string[] {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return line.trim() ? [line] : [];
  }
  const e = obj(event);
  if (e['type'] === 'assistant') {
    const content = obj(e['message'])['content'];
    return (Array.isArray(content) ? content : []).flatMap((c): string[] => {
      const part = obj(c);
      if (part['type'] === 'text' && typeof part['text'] === 'string') return part['text'].split('\n');
      if (part['type'] === 'tool_use') return [`→ ${String(part['name'])} ${toolLine(obj(part['input']))}`.trimEnd()];
      return [];
    });
  }
  if (e['type'] === 'result') return [e['is_error'] === true ? `✗ ${String(e['result'] ?? 'failed')}` : '✓ finished'];
  return [];
}
