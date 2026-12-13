// The page under test: what a browser would do to it, and what a test waits for or checks in it.
import { cleanup } from '@testing-library/preact';

/** The page's state for `visibilityState`, as a browser sets it when the tab is hidden or shown again. */
export function setVisible(visible: boolean): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
  document.dispatchEvent(new Event('visibilitychange'));
}

/**
 * Nothing found: a DOM node is never handed to `assert`, whose message would print it (a happy-dom node's graph is
 * large enough to hang the test).
 */
export function absent(found: Element | null, what = 'it'): void {
  if (found !== null) throw new Error(`${what} is shown: ${found.outerHTML.slice(0, 200)}`);
}

/**
 * Past the time Preact runs the effects of what it just drew (subscriptions, key listeners): the next frame, or 100 ms
 * when no frame comes, as in happy-dom outside `act`.
 */
export function painted(): Promise<void> {
  return new Promise((done) => setTimeout(done, 120));
}

/** Every page drawn by the test taken away, with the effects Preact ends after the next frame. */
export async function unmountAll(): Promise<void> {
  cleanup();
  await painted();
}
