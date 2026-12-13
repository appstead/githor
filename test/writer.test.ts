import assert from 'node:assert/strict';
import test from 'node:test';

import type { Runner, RunResult } from '../src/server/exec.js';
import { clip, COMMIT_SCHEMA, parseAnswer, parseCommitMessage, parsePrText, Writer, writerArgs } from '../src/server/writer.js';

test('writer: Claude Code runs with nothing but the prompt: no tools, settings, MCP servers or saved session', () => {
  const args = writerArgs({ system: 'S', schema: { type: 'object' }, options: { model: 'haiku', effort: 'low' } });
  const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
  assert.equal(args[0], '-p');
  assert.equal(after('--tools'), '');
  assert.equal(after('--setting-sources'), '');
  assert.equal(after('--mcp-config'), '{"mcpServers":{}}');
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
  assert.deepEqual([after('--model'), after('--effort'), after('--system-prompt'), after('--output-format'), after('--json-schema')], ['haiku', 'low', 'S', 'json', '{"type":"object"}']);
});

test("writer: the answer's structured output, or the JSON of its result; an error says why", () => {
  assert.deepEqual(parseAnswer(JSON.stringify({ is_error: false, structured_output: { subject: 's', body: '' } })), { subject: 's', body: '' });
  assert.deepEqual(parseAnswer(JSON.stringify({ result: '{"title":"t","body":"b"}' })), { title: 't', body: 'b' });
  assert.throws(() => parseAnswer(JSON.stringify({ is_error: true, result: 'Credit balance is too low' })), /Credit balance is too low/);
  assert.throws(() => parseAnswer('Error: not logged in'), /gave no answer: Error: not logged in/);
  assert.throws(() => parseAnswer(JSON.stringify({ result: 'Sure! Here is a message.' })), /without the text asked for/);
});

test('writer: a message keeps one subject line; a text without a title or subject is refused', () => {
  assert.deepEqual(parseCommitMessage({ subject: ' feat: x\nsecond line ', body: ' why \n' }), { subject: 'feat: x', body: 'why' });
  assert.throws(() => parseCommitMessage({ subject: '  ', body: 'b' }), /no subject/);
  assert.deepEqual(parsePrText({ title: 'T', body: 42 }), { title: 'T', body: '' });
  assert.throws(() => parsePrText(null), /no title/);
});

test('writer: a long diff is cut at a line, and says how much is left out', () => {
  assert.equal(clip('short', 100), 'short');
  const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
  const cut = clip(long, 120);
  assert.ok(cut.split('\n').slice(0, -1).every((l) => /^line \d+$/.test(l)), 'whole lines only');
  assert.match(cut, /… \(\d+ more characters left out\)$/);
});

test('writer: Claude Code runs with the prompt on stdin; out of time, or failing with nothing printed, is ai_failed', async () => {
  const asked: { args: readonly string[]; input: string | undefined }[] = [];
  const answering = (r: RunResult): Runner => ({ run: async (_c, args, opts) => (asked.push({ args, input: opts.input }), r) });
  const ok = new Writer({ runner: answering({ code: 0, stdout: JSON.stringify({ structured_output: { subject: 's', body: '' } }), stderr: '', timedOut: false }), claude: 'claude' });
  const args = { cwd: '/r', system: 'S', prompt: 'P', schema: COMMIT_SCHEMA, options: { model: 'haiku', effort: 'low' as const } };

  assert.deepEqual(await ok.write(args), { subject: 's', body: '' });
  assert.equal(asked[0]!.input, 'P');
  assert.ok(!asked[0]!.args.includes('P'));

  const slow = new Writer({ runner: answering({ code: -1, stdout: '', stderr: '', timedOut: true }), claude: 'claude' });
  await assert.rejects(() => slow.write(args), { code: 'ai_failed', message: /more than 4 minutes/ });
  const failed = new Writer({ runner: answering({ code: 1, stdout: ' ', stderr: 'not logged in', timedOut: false }), claude: 'claude' });
  await assert.rejects(() => failed.write(args), { code: 'ai_failed', message: /not logged in/ });
  const errorAnswer = new Writer({ runner: answering({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Credit balance is too low' }), stderr: '', timedOut: false }), claude: 'claude' });
  await assert.rejects(() => errorAnswer.write(args), /Credit balance is too low/);
  await assert.rejects(() => ok.write({ ...args, options: { model: 'haiku', effort: 'huge' as 'low' } }), /unknown model or effort: haiku, huge/);
});
