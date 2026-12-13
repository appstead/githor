import './dom';

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/preact';

import { painted, unmountAll } from './view';


// Kept by an older githor, or edited by hand: read once, when the module loads.
localStorage.setItem('githor-agent-prefs', JSON.stringify({ model: 'gpt-9', effort: 'extreme', scenario: 7, writer: { model: 'opus', effort: 'max' } }));
const { usePrefs } = await import('../../src/ui/prefs');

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

test('prefs: what githor does not know falls back to its default, field by field; what it knows is kept', () => {
  render(<Shows name="a" />);

  assert.equal(screen.getByTestId('a').textContent, 'sonnet medium - opus max');
});

test('prefs: a change is kept for the next visit and shown by every part of the page that shows it', async () => {
  render(
    <>
      <Shows name="a" />
      <Shows name="b" />
    </>
  );
  await painted();

  fireEvent.click(screen.getByRole('button', { name: 'set a' }));

  await waitFor(() => assert.equal(screen.getByTestId('b').textContent, 'fable medium ccpr opus max'));
  assert.deepEqual(JSON.parse(localStorage.getItem('githor-agent-prefs') ?? ''), { model: 'fable', effort: 'medium', scenario: 'ccpr', writer: { model: 'opus', effort: 'max' } });
});
