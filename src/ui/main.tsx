// The page: its two tabs, what githor found on this machine, confirmations and toasts.
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';

import type { Methods, Tools } from '../shared/api';
import { themeOf } from '../shared/theme';
import { call, embedded, startPage } from './api';
import { Checkouts } from './checkouts';
import { asks, Dialog, Icon, toasts, type Ask, type Toast } from './components';
import { passShortcuts } from './keys';
import { adoptPrefs } from './prefs';
import { Pulls } from './pulls';
import { Runs } from './runs';

type Page = 'pulls' | 'checkouts';

function ToolStatus({ tools }: { tools: Tools }) {
  const items: [string, 'ok' | 'warn' | 'bad', string][] = [
    ['git', tools.git ? 'ok' : 'bad', tools.git ? 'git found' : 'git not found'],
    ['Claude Code', tools.claude ? 'ok' : 'warn', tools.claude ? 'claude found' : 'claude not found: agents need it or Claudestrator'],
    ['Claudestrator', tools.claudestrator ? 'ok' : 'warn', tools.claudestrator ? `${tools.claudestrator.command}${tools.claudestrator.workspace ? ` · ${tools.claudestrator.workspace}` : ''}` : 'not found: reviews run in Claude Code'],
  ];
  return (
    <div class="status-pill">
      {items.map(([name, state, title]) => (
        <span class="row" style={{ gap: '6px' }} title={title} key={name}>
          <span class={`dot ${state}`} />
          {name}
        </span>
      ))}
    </div>
  );
}

function App() {
  const [page, setPage] = useState<Page>(() => (embedded ? startPage : ((sessionStorage.getItem('githor-page') as Page | null) ?? startPage)));
  const [overview, setOverview] = useState<Methods['overview']['result'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [shownToasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    call('overview', {}).then((o) => (adoptPrefs(o.prefs), setOverview(o)), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const offAsk = asks.on(setAsk);
    const offToast = toasts.on((t) => {
      setToasts((list) => [...list.slice(-3), t]);
      setTimeout(() => setToasts((list) => list.filter((x) => x.id !== t.id)), t.kind === 'bad' ? 9000 : 4000);
    });
    const slash = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
      if (!typing && e.key === '/') {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('[data-search]')?.focus();
      }
    };
    document.addEventListener('keydown', slash);
    return () => {
      offAsk();
      offToast();
      document.removeEventListener('keydown', slash);
    };
  }, []);
  useEffect(() => {
    if (!embedded) sessionStorage.setItem('githor-page', page);
    document.title = `${page === 'pulls' ? 'Pull requests' : 'Checkouts'} · githor`;
  }, [page]);

  const answer = (yes: boolean): void => {
    ask?.resolve(yes);
    setAsk(null);
  };

  return (
    <div class="app">
      <header class="topbar">
        <div class="brand">
          <Icon name="branch" size={18} />
          githor
        </div>
        <nav class="tabs" role="tablist">
          <button class="tab" role="tab" aria-selected={page === 'pulls'} onClick={() => setPage('pulls')}>
            Pull requests
          </button>
          <button class="tab" role="tab" aria-selected={page === 'checkouts'} onClick={() => setPage('checkouts')}>
            Checkouts
          </button>
        </nav>
        <span class="grow" />
        {overview && <ToolStatus tools={overview.tools} />}
      </header>
      <main class="main">
        {error && <div class="banner bad">{error}</div>}
        {overview && (page === 'pulls' ? <Pulls tools={overview.tools} /> : <Checkouts root={overview.root} />)}
        <Runs />
      </main>
      {ask && (
        <Dialog
          title={ask.title}
          onClose={() => answer(false)}
          actions={
            <>
              <button class="btn ghost" onClick={() => answer(false)}>
                Cancel
              </button>
              <button class={`btn ${ask.danger ? 'danger' : 'primary'}`} onClick={() => answer(true)} autoFocus>
                {ask.ok}
              </button>
            </>
          }
        >
          {ask.body}
        </Dialog>
      )}
      <div class="toasts" aria-live="polite">
        {shownToasts.map((t) => (
          <div class={`toast ${t.kind}`} key={t.id}>
            {t.text}
            {t.details && (
              <ul>
                {t.details.slice(0, 8).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

if (embedded) {
  document.documentElement.classList.add('embed');
  // Inside Claudestrator its theme arrives as the dashboard's tokens; asked for once the page listens.
  window.addEventListener('message', (e: MessageEvent<unknown>) => {
    if (e.source !== window.parent) return;
    const theme = themeOf(e.data);
    if (!theme) return;
    const root = document.documentElement.style;
    root.setProperty('color-scheme', theme.scheme);
    for (const [k, v] of Object.entries(theme.vars)) root.setProperty(k, v);
  });
  window.parent.postMessage({ type: 'claudestrator:ready' }, '*');
  passShortcuts();
}

render(<App />, document.getElementById('app')!);
