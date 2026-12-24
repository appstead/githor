import test from 'node:test';
import assert from 'node:assert/strict';

import { themeOf } from '../src/shared/theme.js';

test("theme: the dashboard's tokens become githor's, with tints of the status colours", () => {
  const t = themeOf({ type: 'claudestrator:theme', kind: 'light', tokens: { 'bg-app': '#ffffff', 'text-primary': '#1f1f1f', 'text-secondary': 'rgb(97, 97, 97)', 'hue-err': '#d13438', 'accent-default': '#005fb8' } });
  assert.ok(t);
  assert.equal(t.scheme, 'light');
  assert.equal(t.vars['--gh-bg'], '#ffffff');
  assert.equal(t.vars['--gh-text'], '#1f1f1f');
  assert.equal(t.vars['--gh-danger'], '#d13438');
  assert.equal(t.vars['--gh-danger-bg'], 'color-mix(in srgb, #d13438 13%, #ffffff)');
  assert.equal(t.vars['--gh-text-3'], 'color-mix(in srgb, rgb(97, 97, 97) 80%, #ffffff)');
  assert.equal(t.vars['--gh-card-edge'], undefined);
  assert.equal(t.vars['--gh-ok'], undefined, 'a token not given keeps its own value');
});

test("theme: 'your turn' and the third grey come from the dashboard, or from what an older one has; high contrast edges the cards", () => {
  const now = themeOf({ type: 'claudestrator:theme', kind: 'high-contrast', tokens: { 'bg-app': '#000000', you: '#ff8a65', 'you-on': '#2a0f06', 'text-secondary': '#dddddd', 'text-tertiary': '#cccccc', 'hue-warn': '#ffcc00', 'border-strong': '#ffffff' } });
  assert.deepEqual([now?.vars['--gh-you'], now?.vars['--gh-on-you'], now?.vars['--gh-text-3'], now?.vars['--gh-card-edge']], ['#ff8a65', '#2a0f06', '#cccccc', '#ffffff']);
  const older = themeOf({ type: 'claudestrator:theme', kind: 'dark', tokens: { 'bg-app': '#000000', 'hue-warn': '#ffcc00' } });
  assert.deepEqual([older?.vars['--gh-you'], older?.vars['--gh-on-you'], older?.vars['--gh-you-bg']], ['#ffcc00', '#000000', 'color-mix(in srgb, #ffcc00 13%, #000000)']);
});

test('theme: anything but a colour, or another message, changes nothing', () => {
  const t = themeOf({ type: 'claudestrator:theme', kind: 'high-contrast', tokens: { 'bg-app': 'url(https://x.example/a.png)', 'text-primary': 'red; background: url(x)', 'hue-ok': 'var(--x)' } });
  assert.deepEqual(t, { scheme: 'dark', vars: {} });
  assert.equal(themeOf({ type: 'githor:theme', tokens: {} }), null);
  assert.equal(themeOf('claudestrator:theme'), null);
  assert.equal(themeOf({ type: 'claudestrator:theme', tokens: null }), null);
});
