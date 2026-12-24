// Inside Claudestrator, which draws the header over the page: the page says what goes there and what is left to set up,
// and is told which of it was used.
import { useEffect, useRef } from 'preact/hooks';

import { embedded, hostHeader } from './api';

export type BarItem =
  | { id: string; kind: 'button'; title: string; icon: string; label?: string; busy?: boolean; disabled?: boolean }
  | { id: string; kind: 'menu'; label: string; title: string; icon: string; options: { id: string; label: string; on: boolean }[] };

export interface SetupStep {
  title: string;
  text: string;
  state: 'done' | 'now' | 'later';
  action?: { id: string; label: string };
}
export interface Setup {
  title: string;
  text: string;
  steps: SetupStep[];
}

const post = (message: Record<string, unknown>): void => {
  if (embedded) window.parent.postMessage(message, '*');
};

/** You did something here: what githor has for you is asked for at once. */
export const newsChanged = (): void => post({ type: 'claudestrator:news' });

/** Hears which control of the header, or step of the setup, was used. */
function useUsed(type: 'claudestrator:bar-used' | 'claudestrator:setup-used', on: (id: string, value: string) => void): void {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!hostHeader) return;
    const hear = (e: MessageEvent<unknown>): void => {
      if (e.source !== window.parent || e.data === null || typeof e.data !== 'object') return;
      const { type: kind, id, value } = e.data as { type?: unknown; id?: unknown; value?: unknown };
      if (kind === type && typeof id === 'string') latest.current(id, typeof value === 'string' ? value : '');
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [type]);
}

export function useBar(items: BarItem[], on: (id: string, value: string) => void): void {
  useUsed('claudestrator:bar-used', on);
  const said = JSON.stringify(items);
  useEffect(() => {
    if (hostHeader) post({ type: 'claudestrator:bar', items: JSON.parse(said) as unknown });
  }, [said]);
}

export function useSetup(setup: Setup | null, on: (id: string) => void): void {
  useUsed('claudestrator:setup-used', on);
  const said = JSON.stringify(setup);
  useEffect(() => {
    if (hostHeader) post({ type: 'claudestrator:setup', setup: JSON.parse(said) as unknown });
  }, [said]);
}
