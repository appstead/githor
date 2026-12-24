// The GitHub account gh acts as, always in sight in the header: switched here (`gh auth switch --hostname <host> --user
// <login>`), or in a terminal, which the page notices within seconds.
import { useEffect, useState } from 'preact/hooks';

import type { GhAccount, GhAccounts } from '../shared/api';
import { call } from './api';
import { attempt, channel, Icon, Menu, toast } from './components';

/** The active GitHub account changed: what gh searches as is someone else's now. */
export const accountChanged = channel<string>();

const POLL_MS = 10_000;

const activeOf = (a: GhAccounts | null): GhAccount | null => a?.accounts.find((x) => x.active && x.host === 'github.com') ?? a?.accounts.find((x) => x.active) ?? null;

/** Read when the page is shown again and every few seconds while it is: the server asks gh only when gh changed. */
function useAccounts(): [GhAccounts | null, (next: GhAccounts) => void] {
  const [accounts, setAccounts] = useState<GhAccounts | null>(null);
  useEffect(() => {
    let last: string | null = null;
    let stopped = false;
    const take = (next: GhAccounts): void => {
      if (stopped) return;
      const login = activeOf(next)?.login ?? '';
      if (last !== null && login !== last) {
        if (login) toast('info', `GitHub: now ${login}`);
        accountChanged.emit(login);
      }
      last = login;
      setAccounts(next);
    };
    const read = (): void => {
      if (document.visibilityState === 'visible') call('accounts', {}).then(take, () => undefined);
    };
    read();
    const timer = setInterval(read, POLL_MS);
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    const own = switched.on(take);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus', read);
      own();
    };
  }, []);
  return [accounts, (next) => switched.emit(next)];
}

/** What a switch on this page gave, to every chip shown. */
const switched = channel<GhAccounts>();

export interface Account {
  active: GhAccount | null;
  others: GhAccount[];
  label: string;
  tip: string;
  error: string | null;
  use: (a: GhAccount) => Promise<void>;
}

export function useAccount(): Account {
  const [accounts, set] = useAccounts();
  const active = activeOf(accounts);
  const others = (accounts?.accounts ?? []).filter((a) => a !== active);
  const label = !accounts ? 'GitHub…' : active ? active.login : 'Not signed in';
  const tip = accounts?.error ?? (active ? `gh acts as ${active.login} on ${active.host}${active.ok ? '' : ': its token no longer works'}` : 'gh is signed in to no account');

  const use = async (a: GhAccount): Promise<void> => {
    const next = await attempt(() => call('switchAccount', { host: a.host, login: a.login }));
    if (next) set(next);
  };
  return { active, others, label, tip, error: accounts?.error ?? null, use };
}

export function AccountChip({ account }: { account: Account }) {
  const { active, others, label, tip, error, use } = account;
  return (
    <Menu
      title={tip}
      label={
        <span class="account">
          <Icon name="user" />
          {label}
          {active && !active.ok && <span class="dot bad" />}
        </span>
      }
    >
      {(close) => (
        <>
          <h6>gh acts as</h6>
          {active ? (
            <div class="account-row">
              <span class={`dot ${active.ok ? 'ok' : 'bad'}`} />
              <b>{active.login}</b>
              <span class="muted small">{active.host}</span>
            </div>
          ) : (
            <p class="muted small account-row">{error ?? 'No account: run gh auth login in a terminal.'}</p>
          )}
          {others.length > 0 && (
            <>
              <hr />
              <h6>Switch to</h6>
              {others.map((a) => (
                <button class="menu-item" role="menuitem" key={`${a.host} ${a.login}`} onClick={() => (close(), void use(a))}>
                  <b>{a.login}</b>
                  <span>
                    {a.host}
                    {a.ok ? '' : ' · its token no longer works'} · for every gh on this machine, as gh auth switch does
                  </span>
                </button>
              ))}
            </>
          )}
        </>
      )}
    </Menu>
  );
}
