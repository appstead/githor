// Claude Code run by githor itself (`claude -p`), its stream-json read into lines a person can follow.
import { spawn } from 'node:child_process';

import type { AgentOptions, Effort } from '../shared/api.js';
import { QUIET_ENV } from './exec.js';

/** A program that runs for a while, its output read line by line as it comes. */
export interface Live {
  onLine(fn: (line: string) => void): void;
  /** Called once: the exit code, -1 when it could not start or was killed. */
  onExit(fn: (code: number) => void): void;
  kill(): void;
}

export interface Spawner {
  spawn(cmd: string, args: readonly string[], opts: { cwd: string }): Live;
}

export function processSpawner(): Spawner {
  return {
    spawn(cmd, args, { cwd }) {
      const child = spawn(cmd, args, { cwd, env: { ...process.env, ...QUIET_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
      const lines: ((l: string) => void)[] = [];
      const exits: ((c: number) => void)[] = [];
      let exited = false;
      const exit = (code: number): void => {
        if (exited) return;
        exited = true;
        exits.forEach((f) => f(code));
      };
      const reader = (): ((chunk: Buffer) => void) => {
        let rest = '';
        return (chunk) => {
          const parts = (rest + chunk.toString('utf8')).split('\n');
          rest = parts.pop() ?? '';
          for (const p of parts) lines.forEach((f) => f(p));
        };
      };
      child.stdout.on('data', reader());
      child.stderr.on('data', reader());
      child.on('error', (e) => {
        lines.forEach((f) => f(e.message));
        exit(-1);
      });
      child.on('close', (code) => exit(code ?? -1));
      return {
        onLine: (f) => void lines.push(f),
        onExit: (f) => void exits.push(f),
        kill: () => void child.kill('SIGTERM'),
      };
    },
  };
}

export const MODELS: readonly { id: string; label: string }[] = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function checkOptions(o: AgentOptions): AgentOptions {
  if (!MODELS.some((m) => m.id === o.model) || !EFFORTS.includes(o.effort)) throw new Error(`unknown model or effort: ${o.model}, ${o.effort}`);
  return o;
}

/** Tools an agent that only reads may use. */
export const READ_TOOLS = ['Read', 'Grep', 'Glob', 'Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git show:*)', 'Bash(gh pr view:*)', 'Bash(gh pr diff:*)'];
/** And one that changes files in its worktree: githor commits and pushes, never the agent. */
export const EDIT_TOOLS = [...READ_TOOLS, 'Edit', 'Write', 'MultiEdit', 'Bash(git status:*)'];

export function claudeArgs({ prompt, options, tools }: { prompt: string; options: AgentOptions; tools: readonly string[] }): string[] {
  return ['-p', prompt, '--model', options.model, '--effort', options.effort, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', tools.join(',')];
}

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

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
