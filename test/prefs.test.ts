// The person's picks outlive the page's origin: kept in a file of this user's, read back narrowed, written whole.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PrefsStore } from '../src/server/prefs.js';
import { narrowPrefs, type Prefs } from '../src/shared/prefs.js';

const file = (): string => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'githor-prefs-')), 'nested', 'prefs.json');
const picked: Prefs = { model: 'opus', effort: 'high', scenario: 'ccpr', writer: { model: 'haiku', effort: 'low' } };

test('prefs: none kept is null; a pick is read back as written, by another start too, for this user only', async () => {
  const f = file();
  assert.equal(await new PrefsStore({ file: f }).load(), null);
  await new PrefsStore({ file: f }).save(picked);
  assert.deepEqual(await new PrefsStore({ file: f }).load(), picked, 'the next start of githor, on another port, has it');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['prefs.json'], 'no temporary file left');
});

test('prefs: picks saved one after another keep the last, and a file that is not JSON reads as none', async () => {
  const f = file();
  const store = new PrefsStore({ file: f });
  const models = ['fable', 'opus', 'sonnet', 'haiku', 'opus'];
  await Promise.all(models.map((model) => store.save({ ...picked, model })));
  assert.equal((await store.load())?.model, 'opus');
  fs.writeFileSync(f, '{nope');
  assert.equal(await store.load(), null);
  await store.save(picked);
  assert.deepEqual(await store.load(), picked, 'the next pick writes it again');
});

test('prefs: a file that cannot be read says which, and a failed save does not stop the next', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'githor-prefs-'));
  await assert.rejects(new PrefsStore({ file: dir }).load(), new RegExp(`reading ${dir}`), 'a folder where the file should be');
  const blocked = path.join(dir, 'file');
  fs.writeFileSync(blocked, '');
  const store = new PrefsStore({ file: path.join(blocked, 'prefs.json') });
  await assert.rejects(store.save(picked));
  await assert.rejects(store.save(picked), 'still refused');
  const ok = new PrefsStore({ file: file() });
  await ok.save(picked);
  assert.deepEqual(await ok.load(), picked);
});

test('prefs: what was kept is narrowed field by field; a value of another type, or one no longer offered, is its default', () => {
  const defaults = { model: 'sonnet', effort: 'medium', scenario: null, writer: { model: 'sonnet', effort: 'low' } };
  assert.deepEqual(narrowPrefs(null), defaults);
  assert.deepEqual(narrowPrefs([1, 2]), defaults);
  assert.deepEqual(narrowPrefs(picked), picked);
  assert.deepEqual(narrowPrefs({ model: 'gpt-9', effort: 'extreme', scenario: 7, writer: { model: 'opus', effort: 'max' } }), { ...defaults, writer: { model: 'opus', effort: 'max' } });
  assert.equal(narrowPrefs({ scenario: '' }).scenario, null);
  assert.equal(narrowPrefs({ scenario: 'x'.repeat(101) }).scenario, null);
  assert.deepEqual(narrowPrefs({ writer: 'opus' }).writer, defaults.writer);
});
