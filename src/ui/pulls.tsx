// Pull requests: GitHub's search by role, filtered here; on each, agents and git actions.
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { EFFORTS, FIX_CHECKS_SCENARIO, MODELS } from '../shared/agents';
import type { AgentKind, Effort, PrAction, PrTab, PullRequest, Repo, Scenario, Tools } from '../shared/api';
import { call, openLink, startItem } from './api';
import { accountChanged } from './account';
import { DescribeDialog } from './authoring';
import { ago, attempt, clock, confirm, copy, Icon, Menu, MenuItem, reload, runStarted, since, toast } from './components';
import { newsChanged } from './host';
import { usePrefs, type Prefs } from './prefs';
import { runLine, runOn, Runs, type RunsState } from './runs';

const TAB_NAMES: [PrTab, string][] = [
  ['review', 'Review asked'],
  ['assigned', 'Assigned to me'],
  ['mine', 'Mine'],
  ['open', 'All open'],
  ['drafts', 'Drafts'],
];

const idOf = (pr: PullRequest): string => `${pr.owner}/${pr.repo}#${pr.number}`;

function ReviewBadge({ pr }: { pr: PullRequest }) {
  if (pr.draft) return <span class="badge">Draft</span>;
  if (pr.review === 'approved') return <span class="badge ok">Approved</span>;
  if (pr.review === 'changes') return <span class="badge warn">Changes asked</span>;
  if (pr.asked) return <span class="badge you">Review asked</span>;
  return <span class="badge">No review yet</span>;
}

function Checks({ pr }: { pr: PullRequest }) {
  const failing = pr.failedChecks && pr.totalChecks ? `${pr.failedChecks} of ${pr.totalChecks} ${pr.failedChecks === 1 ? 'fails' : 'fail'}` : 'Fail';
  return (
    <span class="checks">
      {pr.merge === 'conflicting' && (
        <span class="warn">
          <Icon name="conflict" size={15} />
          Conflict
        </span>
      )}
      {pr.checks === 'passing' && pr.merge !== 'conflicting' && (
        <span class="ok">
          <Icon name="done" size={15} />
          Pass
        </span>
      )}
      {pr.checks === 'failing' && (
        <span class="bad">
          <Icon name="failed" size={15} />
          {failing}
        </span>
      )}
      {pr.checks === 'pending' && (
        <span class="run">
          <Icon name="working" size={15} />
          Running
        </span>
      )}
      {pr.checks === 'none' && pr.merge !== 'conflicting' && <span class="faint">None</span>}
    </span>
  );
}

/** What this machine can do with a pull request, and why not when it cannot. */
interface Can {
  review: { ok: boolean; hint: string };
  fix: { ok: boolean; hint: string };
  resolve: { ok: boolean; hint: string };
  scenario: Scenario | null;
  fixViaEngine: boolean;
}

function canDo({ pr, tools, scenarios, prefs }: { pr: PullRequest; tools: Tools; scenarios: Scenario[]; prefs: Prefs }): Can {
  const engine = tools.claudestrator !== null;
  const reviews = scenarios.filter((s) => s.id !== FIX_CHECKS_SCENARIO);
  const scenario = reviews.find((s) => s.id === prefs.scenario) ?? reviews.find((s) => s.id === 'pr-review') ?? reviews[0] ?? null;
  const fixViaEngine = engine && scenarios.some((s) => s.id === FIX_CHECKS_SCENARIO);
  const noLocal = pr.local ? '' : `No checkout of ${pr.repo} here.`;
  const here = Boolean(pr.local) && tools.claude;
  return {
    review: { ok: engine ? scenario !== null : tools.claude, hint: engine ? (scenario ? `Claudestrator: ${scenario.label}.` : 'Claudestrator has no scenario for pull requests.') : tools.claude ? 'Reads the diff and reports; changes nothing.' : 'Needs Claude Code or Claudestrator.' },
    fix: {
      ok: pr.checks === 'failing' && !pr.fork && (fixViaEngine || here),
      hint: pr.checks !== 'failing' ? 'No check fails.' : pr.fork ? 'In a fork: githor cannot push.' : fixViaEngine ? 'Claudestrator scenario; you confirm the push.' : noLocal || (tools.claude ? 'In a worktree; you confirm the push.' : 'Needs Claude Code.'),
    },
    resolve: {
      ok: pr.merge === 'conflicting' && !pr.fork && here,
      hint: pr.merge !== 'conflicting' ? 'No conflicts with its base.' : pr.fork ? 'In a fork: githor cannot push.' : noLocal || (tools.claude ? `Merges ${pr.base} in a worktree; you confirm the push.` : 'Needs Claude Code.'),
    },
    scenario,
    fixViaEngine,
  };
}

type Next = { label: string; look: string } & ({ start: AgentKind } | { act: 'update-branch' } | { open: true });

/** The one button of a row: what the pull request needs next, of what can be done here. */
export function nextStep({ pr, can, me }: { pr: PullRequest; can: Can; me: string | null }): Next {
  if (can.resolve.ok) return { label: 'Resolve and push', look: '', start: 'resolve-conflict' };
  if (can.fix.ok) return { label: 'Fix the checks', look: '', start: 'fix-checks' };
  if (can.review.ok && !pr.draft && pr.author !== me && (pr.asked || pr.review === 'required' || pr.review === 'none')) return { label: 'Start review', look: 'primary', start: 'review' };
  if (pr.behind) return { label: 'Update branch', look: '', act: 'update-branch' };
  return { label: 'Open on GitHub', look: 'ghost', open: true };
}

function Actions({ pr, tools, scenarios, prefs, setPrefs, me, runs }: { pr: PullRequest; tools: Tools; scenarios: Scenario[]; prefs: Prefs; setPrefs: (p: Prefs) => void; me: string | null; runs: RunsState }) {
  const can = canDo({ pr, tools, scenarios, prefs });
  const reviews = scenarios.filter((s) => s.id !== FIX_CHECKS_SCENARIO);
  const [describe, setDescribe] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = runOn(runs.runs, pr);
  const next = nextStep({ pr, can, me });

  const start = async (kind: AgentKind): Promise<void> => {
    const scenario = kind === 'review' ? (can.scenario?.id ?? null) : kind === 'fix-checks' && can.fixViaEngine ? FIX_CHECKS_SCENARIO : null;
    setBusy(true);
    const started = await attempt(() => call('startAgent', { pr, kind, scenario, options: { model: prefs.model, effort: prefs.effort } }));
    setBusy(false);
    if (!started) return;
    toast('ok', `#${pr.number}: ${started.status}`);
    runStarted.emit(started.id);
  };
  const act = async (action: PrAction, ask?: string): Promise<void> => {
    if (ask && !(await confirm({ title: ask, body: <p>{`${idOf(pr)} ${pr.title}`}</p>, ok: 'Yes' }))) return;
    const r = await attempt(() => call('prAction', { pr, action, confirmed: Boolean(ask) }));
    if (!r) return;
    toast('ok', r.message);
    newsChanged();
  };
  const updateBranch = (): Promise<void> => act('update-branch', `Merge ${pr.base} into ${pr.head} on GitHub?`);

  return (
    <div class="row">
      {run ? (
        <button class={`btn link sm ${run.state === 'awaiting-push' ? 'you' : 'run'}`} onClick={() => runs.watch(run.id)}>
          <Icon name={run.state === 'awaiting-push' ? 'download' : 'working'} size={14} />
          {runLine(run)}
        </button>
      ) : (
        <button class={`btn sm ${next.look}`} disabled={busy} onClick={() => ('start' in next ? void start(next.start) : 'act' in next ? void updateBranch() : openLink(pr.url))}>
          {busy && <span class="spinner" />}
          {next.label}
        </button>
      )}
      <Menu look="dots" label={<Icon name="dots" />} title="More for this pull request">
        {(close) => {
          const then = (fn: () => void) => (): void => (close(), fn());
          return (
            <>
              <MenuItem title="Start review" hint={can.review.hint} disabled={!can.review.ok} onClick={then(() => void start('review'))} />
              <MenuItem title="Fix failed checks" hint={can.fix.hint} disabled={!can.fix.ok} onClick={then(() => void start('fix-checks'))} />
              <MenuItem title="Resolve merge conflict and push" hint={can.resolve.hint} disabled={!can.resolve.ok} onClick={then(() => void start('resolve-conflict'))} />
              <MenuItem title="Write description…" hint={tools.claude ? 'From the diff; you edit it before it goes out.' : 'Needs Claude Code.'} disabled={!tools.claude} onClick={then(() => setDescribe(true))} />
              {tools.claudestrator !== null && reviews.length > 1 && (
                <div class="menu-fields one">
                  <div class="field">
                    <label>Review scenario</label>
                    <select class="input" value={can.scenario?.id ?? ''} onChange={(e) => setPrefs({ ...prefs, scenario: e.currentTarget.value })}>
                      {reviews.map((s) => (
                        <option key={s.id} value={s.id} title={s.description}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
              <div class="menu-fields">
                <div class="field">
                  <label>Model</label>
                  <select class="input" value={prefs.model} onChange={(e) => setPrefs({ ...prefs, model: e.currentTarget.value })} title="For Claude Code run by githor; Claudestrator's scenarios set their own">
                    {MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div class="field">
                  <label>Effort</label>
                  <select class="input" value={prefs.effort} onChange={(e) => setPrefs({ ...prefs, effort: e.currentTarget.value as Effort })}>
                    {EFFORTS.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <hr />
              <MenuItem title="Open on GitHub" onClick={then(() => openLink(pr.url))} />
              <MenuItem title="Copy link" onClick={then(() => copy(pr.url))} />
              <MenuItem title="Checkout locally" hint={pr.local ? `${pr.head} in ${pr.local}` : `No checkout of ${pr.repo} here.`} disabled={!pr.local} onClick={then(() => void act('checkout'))} />
              <MenuItem title="Update branch" hint={`Merges ${pr.base} in, on GitHub.`} onClick={then(() => void updateBranch())} />
              <MenuItem title="Re-run failed checks" hint={pr.checks === 'failing' ? 'The failed jobs, again.' : 'No check fails.'} disabled={pr.checks !== 'failing'} onClick={then(() => void act('rerun-failed', 'Re-run the failed checks?'))} />
              {pr.draft ? (
                <MenuItem title="Ready for review" hint="Reviewers are notified." onClick={then(() => void act('ready', 'Mark it ready for review?'))} />
              ) : (
                <MenuItem title="Convert to draft" onClick={then(() => void act('draft', 'Convert it to a draft?'))} />
              )}
            </>
          );
        }}
      </Menu>
      {describe && <DescribeDialog pr={pr} onClose={() => setDescribe(false)} />}
    </div>
  );
}

/** Checkouts on a default branch that is behind origin's, with nothing uncommitted in the way: one button updates them. */
function BehindCard() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call('checkouts', {}).then((r) => setRepos(r.repos), () => undefined), []);
  useEffect(() => {
    void load();
    return reload.on(() => void load());
  }, [load]);
  const behind = repos.filter((r) => !r.error && r.branch !== null && r.branch === r.defaultBranch && r.behind > 0 && r.ahead === 0 && Object.values(r.changes).every((n) => n === 0));
  const first = behind[0];
  if (!first) return null;
  const update = async (): Promise<void> => {
    setBusy(true);
    const out = await Promise.all(behind.map((r) => attempt(() => call('updateRepo', { repo: r.name }))));
    setBusy(false);
    for (const o of out) if (o) toast(o.ok ? 'ok' : 'bad', `${o.repo}: ${o.message}`);
    await load();
  };
  return (
    <article class="run">
      <div class="run-row">
        <Icon name="branch" size={20} />
        <div class="grow">
          <b>{behind.length === 1 ? `${first.name} is ${first.behind} commit${first.behind === 1 ? '' : 's'} behind ${first.branch}` : `${behind.length} repositories are behind their default branch`}</b>
          <span>{behind.length === 1 ? 'Nothing uncommitted, so it can fast-forward.' : `${behind.map((r) => r.name).join(', ')}. Nothing uncommitted, so they can fast-forward.`}</span>
        </div>
        <button class="btn sm" disabled={busy} onClick={() => void update()}>
          {busy && <span class="spinner" />}
          {behind.length === 1 ? `Update ${first.branch}` : 'Update them'}
        </button>
      </div>
    </article>
  );
}

const CHECK_FILTERS: [string, string][] = [
  ['any', 'Any'],
  ['passing', 'Pass'],
  ['failing', 'Fail'],
  ['pending', 'Running'],
  ['none', 'None'],
];

export function Pulls({ tools, runs, onLoading }: { tools: Tools; runs: RunsState; onLoading: (loading: boolean) => void }) {
  // Opened at a pull request that asks your review: in the list it is news of.
  const [sought, setSought] = useState(/#\d+$/.test(startItem) ? startItem : null);
  const [tab, setTab] = useState<PrTab>(() => (sought ? 'review' : ((sessionStorage.getItem('githor-tab') as PrTab | null) ?? 'mine')));
  const [data, setData] = useState<{ counts: Record<PrTab, number>; total: number; items: PullRequest[]; owners: string[]; at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [repo, setRepo] = useState('');
  const [checks, setChecks] = useState('any');
  const [author, setAuthor] = useState('');
  const [labels, setLabels] = useState('');
  const [drafts, setDrafts] = useState(true);
  const [conflicts, setConflicts] = useState(false);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [prefs, setPrefs] = usePrefs();
  const [me, setMe] = useState(tools.gh.user);

  const latest = useRef(0);
  const load = useCallback(
    async (refresh: boolean) => {
      // Only the last request is shown: an answer for the tab left a moment ago would put its list under this one.
      const mine = ++latest.current;
      onLoading(true);
      try {
        const got = await call('pulls', { tab, refresh });
        if (mine !== latest.current) return;
        setData(got);
        setError(null);
      } catch (e) {
        if (mine === latest.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mine === latest.current) onLoading(false);
      }
    },
    [tab, onLoading]
  );
  useEffect(() => {
    sessionStorage.setItem('githor-tab', tab);
    void load(false);
  }, [tab, load]);
  useEffect(() => {
    if (tools.claudestrator) void attempt(() => call('scenarios', {})).then((s) => s && setScenarios(s));
  }, [tools.claudestrator]);
  useEffect(() => {
    // A pull request's checks change by themselves: read again every two minutes while the page is visible.
    const t = setInterval(() => document.visibilityState === 'visible' && void load(false), 120_000);
    // Another account sees other pull requests (assigned to it, asking its review).
    const offAccount = accountChanged.on((login) => {
      setMe(login);
      void load(false);
    });
    const offReload = reload.on(() => void load(true));
    return () => {
      clearInterval(t);
      offAccount();
      offReload();
    };
  }, [load]);

  const items = data?.items ?? [];
  useEffect(() => {
    if (!sought || !data) return;
    const row = document.getElementById(sought);
    row?.scrollIntoView?.({ block: 'center' });
    // Reviewed meanwhile, or not yours to review: it is among all the open ones.
    if (!row && tab === 'review') setTab('open');
    else if (!row) setSought(null);
  }, [sought, data, tab]);
  const repos = useMemo(() => [...new Set(items.map((p) => p.repo))].sort(), [items]);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const wanted = labels.split(',').map((l) => l.trim().toLowerCase()).filter(Boolean);
    const who = author.trim().toLowerCase();
    return items.filter(
      (p) =>
        (!repo || p.repo === repo) &&
        (checks === 'any' || p.checks === checks) &&
        (!who || p.author.toLowerCase().includes(who)) &&
        (!wanted.length || wanted.every((w) => p.labels.some((l) => l.toLowerCase() === w))) &&
        (drafts || !p.draft) &&
        (!conflicts || p.merge === 'conflicting') &&
        words.every((w) => `${p.title} #${p.number} ${p.repo} ${p.author} ${p.head}`.toLowerCase().includes(w))
    );
  }, [items, q, repo, checks, author, labels, drafts, conflicts]);
  const filters = [repo, checks !== 'any', author.trim(), labels.trim(), !drafts, conflicts].filter(Boolean).length;
  const clear = (): void => {
    setRepo('');
    setChecks('any');
    setAuthor('');
    setLabels('');
    setDrafts(true);
    setConflicts(false);
  };

  return (
    <div class="page">
      <div class="toolbar">
        <div class="segments" role="tablist">
          {TAB_NAMES.map(([id, name]) => (
            <button key={id} class="segment" role="tab" aria-selected={tab === id} onClick={() => (setSought(null), setTab(id))}>
              {name}
              <span class="count">{data ? data.counts[id] : '·'}</span>
            </button>
          ))}
        </div>
        <span class="grow" />
        <label class="search">
          <Icon name="search" />
          <input placeholder="Search" aria-label="Search title, repository, author" value={q} onInput={(e) => setQ(e.currentTarget.value)} data-search title="Title, number, repository, author, branch ( / )" />
        </label>
        <Menu
          look="btn line"
          title="Which pull requests to show"
          label={
            <>
              <Icon name="filter" size={15} />
              Filter{filters > 0 && <span class="count">{filters}</span>}
            </>
          }
        >
          {() => (
            <div class="menu-fields one filters">
              <div class="field">
                <label for="f-repo">Repository</label>
                <select id="f-repo" class="input" value={repo} onChange={(e) => setRepo(e.currentTarget.value)}>
                  <option value="">All</option>
                  {repos.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div class="field">
                <label for="f-checks">Checks</label>
                <select id="f-checks" class="input" value={checks} onChange={(e) => setChecks(e.currentTarget.value)}>
                  {CHECK_FILTERS.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              <div class="field">
                <label for="f-author">Author</label>
                <input id="f-author" class="input" value={author} onInput={(e) => setAuthor(e.currentTarget.value)} />
              </div>
              <div class="field">
                <label for="f-labels">Labels</label>
                <input id="f-labels" class="input" placeholder="bug, hotfix" value={labels} onInput={(e) => setLabels(e.currentTarget.value)} />
              </div>
              <label class="check">
                <input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.currentTarget.checked)} />
                Include drafts
              </label>
              <label class="check">
                <input type="checkbox" checked={conflicts} onChange={(e) => setConflicts(e.currentTarget.checked)} />
                With conflicts
              </label>
              {filters > 0 && (
                <button class="btn ghost sm" onClick={clear}>
                  Clear the filters
                </button>
              )}
            </div>
          )}
        </Menu>
      </div>
      {error && <div class="banner bad">{error}</div>}
      <table class="table pulls">
        <thead>
          <tr>
            <th>Pull request</th>
            <th>Review</th>
            <th>Checks</th>
            <th>Updated</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {!data &&
            !error &&
            [0, 1, 2, 3].map((i) => (
              <tr class="skeleton" key={i}>
                {[0, 1, 2, 3, 4].map((j) => (
                  <td key={j} />
                ))}
              </tr>
            ))}
          {data && !shown.length && (
            <tr class="empty">
              <td colSpan={5}>{items.length ? 'No pull request matches the filters.' : 'No open pull request here.'}</td>
            </tr>
          )}
          {shown.map((pr) => (
            <tr class={`data ${sought === idOf(pr) ? 'sought' : ''}`} id={idOf(pr)} key={idOf(pr)}>
              <td class="main-col">
                <a class="title" onClick={() => openLink(pr.url)} title={`${pr.head} → ${pr.base}`}>
                  {pr.title}
                </a>
                <span class="sub">
                  {pr.repo} #{pr.number} by {pr.author === me ? 'you' : pr.author}
                  {pr.labels.map((l) => (
                    <span class="label" key={l}>
                      {l}
                    </span>
                  ))}
                </span>
              </td>
              <td>
                <ReviewBadge pr={pr} />
              </td>
              <td>
                <Checks pr={pr} />
              </td>
              <td class="when" title={`${ago(pr.updatedAt)}, ${pr.updatedAt}`}>
                {since(pr.updatedAt)}
              </td>
              <td class="actions">
                <Actions pr={pr} tools={tools} scenarios={scenarios} prefs={prefs} setPrefs={setPrefs} me={me} runs={runs} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data && (data.total > data.items.length || shown.length < data.items.length) && (
        <p class="foot">
          Showing {shown.length} of {data.items.length}
          {data.total > data.items.length ? ` (GitHub has ${data.total}; the first ${data.items.length} are listed)` : ''}, updated {clock(data.at)}
        </p>
      )}
      <div class="cards">
        <Runs {...runs} />
        <BehindCard />
      </div>
    </div>
  );
}
