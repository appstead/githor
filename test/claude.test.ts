// Claude Code as githor runs it: exactly the tools a run needs, nothing of the folder's own settings, the prompt on stdin.
import assert from 'node:assert/strict';
import test from 'node:test';

import { claudeArgs, EDIT_TOOLS, READ_TOOLS } from '../src/server/claude.js';

const OPTIONS = { model: 'sonnet', effort: 'medium' as const };
const after = (args: readonly string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

test('a review gets tools that only read; no agent gets a shell', () => {
  const review = claudeArgs({ options: OPTIONS, tools: READ_TOOLS });
  assert.equal(after(review, '--tools'), 'Read,Grep,Glob');
  assert.equal(after(review, '--permission-mode'), 'dontAsk', 'nothing beyond its tools is approved');
  const edit = claudeArgs({ options: OPTIONS, tools: EDIT_TOOLS });
  assert.equal(after(edit, '--tools'), 'Read,Grep,Glob,Edit,Write');
  assert.equal(after(edit, '--permission-mode'), 'acceptEdits');
  for (const args of [review, edit]) assert.ok(!args.some((a) => /Bash/.test(a)), 'no Bash, not even git log');
  assert.equal(after(claudeArgs({ options: OPTIONS, tools: [] }), '--tools'), '', 'none at all for a review without a checkout');
});

test("every agent ignores the folder's settings, hooks and MCP servers: a pull request's .claude/ runs nothing", () => {
  for (const tools of [READ_TOOLS, EDIT_TOOLS]) {
    const args = claudeArgs({ options: OPTIONS, tools });
    assert.ok(args.includes('--restricted'));
    assert.equal(after(args, '--setting-sources'), '');
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(after(args, '--mcp-config'), '{"mcpServers":{}}');
    assert.ok(args.includes('--no-session-persistence'));
  }
});

test('the prompt is not an argument: it goes to stdin', () => {
  const args = claudeArgs({ options: OPTIONS, tools: EDIT_TOOLS });
  assert.equal(args[0], '-p');
  assert.ok(args[1]!.startsWith('--'), 'no prompt after -p');
});
