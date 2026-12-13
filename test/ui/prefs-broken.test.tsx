import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { render, screen } from '@testing-library/preact';

// Not JSON at all: the page still opens, with the defaults.
localStorage.setItem('githor-agent-prefs', '{not json');
const { usePrefs } = await import('../../src/ui/prefs');

function Shows() {
  const [p] = usePrefs();
  return <span data-testid="p">{`${p.model} ${p.effort} ${p.scenario ?? '-'} ${p.writer.model} ${p.writer.effort}`}</span>;
}

test('prefs: kept prefs that are not JSON give the defaults', () => {
  render(<Shows />);

  assert.equal(screen.getByTestId('p').textContent, 'sonnet medium - sonnet low');
});
