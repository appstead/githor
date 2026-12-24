// The page: its two tabs, what githor found on this machine, confirmations and toasts.
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';

import type { Methods, Tools } from '../shared/api';
import { themeOf } from '../shared/theme';
import { AccountChip, useAccount } from './account';
import { call, embedded, hostHeader, startPage } from './api';
import { Checkouts } from './checkouts';
import { asks, Dialog, Icon, reload, toasts, type Ask, type Toast } from './components';
import { useBar, useSetup } from './host';
import { passShortcuts } from './keys';
import { adoptPrefs } from './prefs';
import { Pulls } from './pulls';
import { useRuns } from './runs';
import { SetupScreen, setupOf } from './setup';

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

/** The page's header: Claudestrator's when it draws one (told what goes in it), githor's own otherwise. */
function Header({ page, setPage, tools, loading }: { page: Page; setPage: (p: Page) => void; tools: Tools | null; loading: boolean }) {
  const account = useAccount();
  const { active, others } = account;
  const key = (a: { host: string; login: string }): string => `${a.host} ${a.login}`;
  useBar(
    [
      { id: 'account', kind: 'menu', icon: 'users', label: account.label, title: account.tip, options: [...(active ? [active] : []), ...others].map((a) => ({ id: key(a), label: `${a.login} on ${a.host}${a.ok ? '' : ': its token no longer works'}`, on: a === active })) },
      { id: 'refresh', kind: 'button', icon: 'refresh', title: 'Read it again (r)', busy: loading, disabled: loading },
    ],
    (id, value) => {
      if (id === 'refresh') return reload.emit();
      const other = others.find((a) => key(a) === value);
      if (other) void account.use(other);
    }
  );
  if (hostHeader) return null;
  const tab = (id: Page, name: string) => (
    <button class="tab" role="tab" aria-selected={page === id} onClick={() => setPage(id)}>
      {name}
    </button>
  );
  return (
    <header class="topbar">
      {!embedded && (
        <>
          <div class="brand">
            <Icon name="branch" size={18} />
            githor
          </div>
          <nav class="tabs" role="tablist">
            {tab('pulls', 'Pull requests')}
            {tab('checkouts', 'Checkouts')}
          </nav>
        </>
      )}
      <span class="grow" />
      {!embedded && tools && <ToolStatus tools={tools} />}
      <AccountChip account={account} />
      <button class="btn ghost sm icon" disabled={loading} onClick={() => reload.emit()} title="Read it again (r)" aria-label="Refresh">
        {loading ? <span class="spinner" /> : <Icon name="refresh" />}
      </button>
    </header>
  );
}

function App() {
  const [page, setPage] = useState<Page>(() => (embedded ? startPage : ((sessionStorage.getItem('githor-page') as Page | null) ?? startPage)));
  const [overview, setOverview] = useState<Methods['overview']['result'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [shownToasts, setToasts] = useState<Toast[]>([]);
  const [loading, setLoading] = useState(false);
  const runs = useRuns();
  const read = async (refresh: boolean): Promise<void> => {
    setLoading(true);
    await call('overview', { refresh }).then((o) => (adoptPrefs(o.prefs), setOverview(o), setError(null)), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    setLoading(false);
  };
  const again = (): void => void read(true);
  const setup = overview && setupOf({ tools: overview.tools, version: overview.version, page });
  useSetup(setup, again);

  useEffect(() => {
    void read(false);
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
      // Not over a dialog: what it asks about is on the page as it was read.
      if (!typing && e.key === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey && !document.querySelector('.dialog')) reload.emit();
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
      <Header page={page} setPage={setPage} tools={overview?.tools ?? null} loading={loading} />
      <main class="main">
        {error && <div class="banner bad">{error}</div>}
        {overview &&
          (setup ? (
            !hostHeader && <SetupScreen setup={setup} busy={loading} onAgain={again} />
          ) : page === 'pulls' ? (
            <Pulls tools={overview.tools} runs={runs} onLoading={setLoading} />
          ) : (
            <Checkouts root={overview.root} runs={runs} onLoading={setLoading} />
          ))}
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
