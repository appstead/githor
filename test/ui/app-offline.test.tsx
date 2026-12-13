import './dom';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { screen } from '@testing-library/preact';

import { fakeServer } from './server';
import { absent } from './view';

// githor stopped while its page stayed open: every request fails to connect.
fakeServer();
globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
await import('../../src/ui/main');

test('app: githor not running is said at the top, and no tab is drawn on nothing', async () => {
  await screen.findByText('githor is not running: start it again');

  absent(document.querySelector('.card'), 'a tab');
  absent(document.querySelector('.status-pill'), 'the tools');
  assert.ok(screen.getByRole('tab', { name: 'Pull requests' }));
});
