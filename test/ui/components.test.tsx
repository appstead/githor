import './dom';

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { fireEvent, render, screen } from '@testing-library/preact';

import { ago, asks, attempt, confirm, copy, Dialog, Menu, MenuItem, toast, toasts, type Ask, type Toast } from '../../src/ui/components';
import { absent, unmountAll } from './view';

afterEach(unmountAll);

function heard<T>(ch: { on: (l: (v: T) => void) => () => void }): { got: T[]; off: () => void } {
  const got: T[] = [];
  return { got, off: ch.on((v) => got.push(v)) };
}

test('ago: a time is said in the largest unit it fills, and a date past a month', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const at = (s: number): string => ago(new Date(now - s * 1000).toISOString(), now);

  assert.equal(at(0), 'just now');
  assert.equal(at(59), 'just now');
  assert.equal(at(60), '1 min ago');
  assert.equal(at(3599), '59 min ago');
  assert.equal(at(3600), '1 h ago');
  assert.equal(at(86_399), '23 h ago');
  assert.equal(at(86_400), 'yesterday');
  assert.equal(at(86_400 * 2), '2 days ago');
  assert.equal(at(86_400 * 29), '29 days ago');
  assert.equal(at(86_400 * 30), new Date(now - 86_400 * 30 * 1000).toLocaleDateString());
  assert.equal(ago(new Date(now + 60_000).toISOString(), now), 'just now', 'a clock a little ahead is not "in the future"');
});

test('confirm: the answer to the question shown is what the promise gives', async () => {
  const shown = heard<Ask>(asks);

  const yes = confirm({ title: 'Delete?', body: 'b', ok: 'Delete', danger: true });
  shown.got[0]?.resolve(true);
  const no = confirm({ title: 'Push?', body: 'b', ok: 'Push' });
  shown.got[1]?.resolve(false);

  assert.equal(await yes, true);
  assert.equal(await no, false);
  assert.deepEqual(shown.got.map((a) => [a.title, a.ok, a.danger]), [['Delete?', 'Delete', true], ['Push?', 'Push', undefined]]);
  shown.off();
});

test('attempt: a failure becomes a toast and no result; a success is passed on and says nothing', async () => {
  const t = heard<Toast>(toasts);

  assert.equal(await attempt(async () => 5), 5);
  assert.equal(await attempt(() => Promise.reject(new Error('it broke'))), undefined);
  assert.equal(await attempt(() => Promise.reject('plain')), undefined);

  assert.deepEqual(t.got.map((x) => [x.kind, x.text]), [['bad', 'it broke'], ['bad', 'plain']]);
  t.off();
});

test('toast: details are kept only when there are some, and each toast has its own id', () => {
  const t = heard<Toast>(toasts);

  toast('ok', 'one');
  toast('bad', 'two', []);
  toast('bad', 'three', ['a: failed']);

  assert.equal('details' in t.got[0]!, false);
  assert.equal('details' in t.got[1]!, false);
  assert.deepEqual(t.got[2]?.details, ['a: failed']);
  assert.equal(new Set(t.got.map((x) => x.id)).size, 3);
  t.off();
});

test('copy: the clipboard gets the text, and a page without one says so', async () => {
  const t = heard<Toast>(toasts);
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => void written.push(s) } });
  copy('feat/x');
  await new Promise((r) => setTimeout(r, 0));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
  copy('feat/y');
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(written, ['feat/x']);
  assert.deepEqual(t.got.map((x) => [x.kind, x.text]), [['ok', 'Copied feat/x'], ['bad', 'The clipboard is not available here']]);
  t.off();
});

test('dialog: Escape and a click on the backdrop close it; a click inside does not', () => {
  let closed = 0;
  render(
    <Dialog title="Clean" onClose={() => closed++} actions={<button>OK</button>}>
      <p>inside</p>
    </Dialog>
  );
  const dialog = screen.getByRole('dialog', { name: 'Clean' });

  fireEvent.mouseDown(screen.getByText('inside'));
  assert.equal(closed, 0);
  fireEvent.keyDown(document, { key: 'Enter' });
  assert.equal(closed, 0);
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(closed, 1);
  fireEvent.mouseDown(dialog.parentElement!);
  assert.equal(closed, 2);
});

test('menu: opens on its button; Escape, a click outside or an item close it; a disabled item does nothing', () => {
  const picked: string[] = [];
  render(
    <>
      <p>outside</p>
      <Menu label="Agents">
        {(close) => (
          <>
            <MenuItem title="Review" hint="reads" onClick={() => (picked.push('review'), close())} />
            <MenuItem title="Fix" disabled onClick={() => picked.push('fix')} />
          </>
        )}
      </Menu>
    </>
  );
  const button = screen.getByRole('button', { name: /Agents/ });
  const open = (): void => void fireEvent.click(button);

  absent(screen.queryByRole('menu'));
  open();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.ok(screen.getByText('reads'));
  fireEvent.keyDown(document, { key: 'Escape' });
  absent(screen.queryByRole('menu'));

  open();
  fireEvent.mouseDown(screen.getByRole('menuitem', { name: /Review/ }));
  assert.ok(screen.getByRole('menu'), 'a press inside keeps it open');
  fireEvent.mouseDown(screen.getByText('outside'));
  absent(screen.queryByRole('menu'));

  open();
  fireEvent.click(screen.getByRole('menuitem', { name: /Fix/ }));
  assert.deepEqual(picked, []);
  fireEvent.click(screen.getByRole('menuitem', { name: /Review/ }));
  assert.deepEqual(picked, ['review']);
  absent(screen.queryByRole('menu'));
});
