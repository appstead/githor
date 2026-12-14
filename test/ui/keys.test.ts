import './dom';

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { passShortcuts } from '../../src/ui/keys';

// What the page posts to Claudestrator, the window around its frame, and where to.
const posted: [unknown, string][] = [];
window.parent.postMessage = ((message: unknown, origin: string) => void posted.push([message, origin])) as typeof window.postMessage;
passShortcuts();
beforeEach(() => void (posted.length = 0));

const press = (init: KeyboardEventInit, on: EventTarget = document.body, type = 'keydown'): void => void on.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
const sent = (): unknown[] => posted.map(([m]) => m);

test('keys: a shortcut goes to Claudestrator with what the editor reads a key by, to whatever window holds the frame', () => {
  press({ key: 'p', code: 'KeyP', keyCode: 80, metaKey: true, shiftKey: true, repeat: true });
  assert.deepEqual(posted, [[{ type: 'claudestrator:keydown', key: 'p', code: 'KeyP', keyCode: 80, ctrlKey: false, metaKey: true, altKey: false, shiftKey: true, repeat: true }, '*']]);
});

test('keys: Ctrl, Cmd or Alt makes a shortcut, and so does a function key on its own', () => {
  press({ key: '`', code: 'Backquote', ctrlKey: true });
  press({ key: 'b', code: 'KeyB', metaKey: true });
  press({ key: 'f', code: 'KeyF', altKey: true, shiftKey: true });
  for (let n = 1; n <= 12; n++) press({ key: `F${n}`, code: `F${n}` });
  assert.deepEqual(sent().map((m) => (m as { key: string }).key), ['`', 'b', 'f', ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)]);
});

test('keys: typing stays in the page: plain keys, Shift, Escape, Enter, Tab and arrows', () => {
  for (const key of ['a', 'R', '/', ' ', 'Escape', 'Enter', 'Tab', 'ArrowDown', 'Backspace', 'F']) press({ key, shiftKey: key === 'R' || key === 'F' });
  assert.deepEqual(posted, []);
});

test('keys: a shortcut typed in a text field goes too, typing in it does not', () => {
  const input = document.createElement('input');
  document.body.append(input);
  press({ key: 'a', code: 'KeyA' }, input);
  press({ key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }, input);
  input.remove();
  assert.deepEqual(sent().map((m) => (m as { key: string }).key), ['P']);
});

test('keys: one the page handles itself (prevented) stays, and a key let go is not sent', () => {
  const own = (e: KeyboardEvent): void => {
    if (e.key === 'k') e.preventDefault();
  };
  document.addEventListener('keydown', own);
  press({ key: 'k', code: 'KeyK', ctrlKey: true });
  document.removeEventListener('keydown', own);
  press({ key: 'k', code: 'KeyK', ctrlKey: true }, document.body, 'keyup');
  assert.deepEqual(posted, []);
  press({ key: 'k', code: 'KeyK', ctrlKey: true });
  assert.equal(posted.length, 1, 'not prevented any more: it goes');
});
