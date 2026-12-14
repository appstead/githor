import './dom';

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/preact';

import { toasts, type Toast } from '../../src/ui/components';
import { fakeServer, Refusal } from './server';
import { painted, unmountAll } from './view';

// Kept in this browser by an older githor, or edited by hand: read once, when the module loads, to bring them over.
localStorage.setItem('githor-agent-prefs', JSON.stringify({ model: 'gpt-9', effort: 'extreme', scenario: 7, writer: { model: 'opus', effort: 'max' } }));
const server = fakeServer();
const { adoptPrefs, usePrefs } = await import('../../src/ui/prefs');
const toasted: Toast[] = [];
toasts.on((t) => toasted.push(t));

afterEach(unmountAll);

function Shows({ name }: { name: string }) {
  const [p, set] = usePrefs();
  return (
    <p>
      <span data-testid={name}>{`${p.model} ${p.effort} ${p.scenario ?? '-'} ${p.writer.model} ${p.writer.effort}`}</span>
      <button onClick={() => set({ ...p, model: 'fable', scenario: 'ccpr' })}>{`set ${name}`}</button>
    </p>
  );
}

test("prefs: the browser's old picks, narrowed field by field, go to a server that has none, once, and leave the browser", async () => {
  render(<Shows name="a" />);
  assert.equal(screen.getByTestId('a').textContent, 'sonnet medium - opus max');

  adoptPrefs(null);
  await waitFor(() => assert.equal(localStorage.getItem('githor-agent-prefs'), null));
  assert.deepEqual(server.of('setPrefs'), [{ prefs: { model: 'sonnet', effort: 'medium', scenario: null, writer: { model: 'opus', effort: 'max' } } }]);
  adoptPrefs(null);
  await painted();
  assert.equal(server.of('setPrefs').length, 1, 'nothing left in the browser: nothing more is sent');
});

test("prefs: the server's picks are the page's, and a change goes to the server and to every part that shows it", async () => {
  render(
    <>
      <Shows name="a" />
      <Shows name="b" />
    </>
  );
  await painted();
  adoptPrefs({ model: 'haiku', effort: 'high', scenario: null, writer: { model: 'sonnet', effort: 'low' } });
  await waitFor(() => assert.equal(screen.getByTestId('b').textContent, 'haiku high - sonnet low'));

  fireEvent.click(screen.getByRole('button', { name: 'set a' }));

  await waitFor(() => assert.equal(screen.getByTestId('b').textContent, 'fable high ccpr sonnet low'));
  await waitFor(() => assert.deepEqual(server.of('setPrefs').at(-1), { prefs: { model: 'fable', effort: 'high', scenario: 'ccpr', writer: { model: 'sonnet', effort: 'low' } } }));
  assert.equal(localStorage.getItem('githor-agent-prefs'), null, 'not in the browser, whose storage goes with the port');
});

test('prefs: a pick the server could not keep says so, and still shows', async () => {
  server.set({ setPrefs: () => Promise.reject(new Refusal('io', 'disk full')) });
  render(<Shows name="a" />);
  fireEvent.click(screen.getByRole('button', { name: 'set a' }));
  await waitFor(() => assert.ok(toasted.some((t) => t.kind === 'bad' && t.text === 'Your choice is not kept: disk full')));
  assert.equal(screen.getByTestId('a').textContent, 'fable high ccpr sonnet low');
});
