// Pull requests: GitHub's search by role, filtered here; on each, agents and git actions.
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { EFFORTS, FIX_CHECKS_SCENARIO, MODELS } from '../shared/agents';
import type { AgentKind, ChecksState, Effort, PrAction, PrTab, PullRequest, Scenario, Tools } from '../shared/api';
import { call, openLink } from './api';
import { accountChanged, AccountChip } from './account';
import { DescribeDialog } from './authoring';
import { ago, attempt, clock, confirm, copy, Icon, Menu, MenuItem, runStarted, toast } from './components';
import { usePrefs, type Prefs } from './prefs';

const TAB_NAMES: [PrTab, string][] = [
  ['assigned', 'Assigned to me'],
  ['review', 'Review requested'],
  ['mine', 'Created by me'],
  ['open', 'All open'],
  ['drafts', 'Drafts'],
];

function ReviewBadge({ pr }: { pr: PullRequest }) {
  if (pr.draft) return <span class="badge">Draft</span>;
  if (pr.review === 'approved') return <span class="badge ok">Approved</span>;
  if (pr.review === 'changes') return <span class="badge bad">Changes requested</span>;
  if (pr.review === 'required') return <span class="badge info">Review needed</span>;
  return null;
}

function ChecksBadge({ checks, merge }: { checks: ChecksState; merge: PullRequest['merge'] }) {
  return (
    <span class="row" style={{ gap: '6px' }}>
      {checks === 'passing' && <span class="badge ok">Checks passing</span>}
      {checks === 'failing' && <span class="badge bad">Checks failing</span>}
      {checks === 'pending' && <span class="badge warn">Checks running</span>}
      {merge === 'conflicting' && <span class="badge bad">Conflicts</span>}
    </span>
  );
}

function AgentsMenu({ pr, tools, scenarios, prefs, setPrefs }: { pr: PullRequest; tools: Tools; scenarios: Scenario[]; prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  const engine = tools.claudestrator !== null;
  const reviewScenarios = scenarios.filter((s) => s.id !== FIX_CHECKS_SCENARIO);
  const scenario = reviewScenarios.find((s) => s.id === prefs.scenario) ?? reviewScenarios.find((s) => s.id === 'pr-review') ?? reviewScenarios[0] ?? null;
  const fixViaEngine = engine && scenarios.some((s) => s.id === FIX_CHECKS_SCENARIO);
  const canRun = engine || tools.claude;
  const [describe, setDescribe] = useState(false);
  const noLocal = pr.local ? '' : `No checkout of ${pr.repo} here.`;

  const start = async (kind: AgentKind, close: () => void): Promise<void> => {
    close();
    const scenarioId = kind === 'review' ? (scenario?.id ?? null) : kind === 'fix-checks' && fixViaEngine ? FIX_CHECKS_SCENARIO : null;
    const run = await attempt(() => call('startAgent', { pr, kind, scenario: scenarioId, options: { model: prefs.model, effort: prefs.effort } }));
    if (!run) return;
    toast('ok', `#${pr.number}: ${run.status}`);
    runStarted.emit(run.id);
  };
  const act = async (action: PrAction, close: () => void, ask?: string): Promise<void> => {
    close();
    if (ask && !(await confirm({ title: ask, body: <p>{`${pr.owner}/${pr.repo}#${pr.number} ${pr.title}`}</p>, ok: 'Yes' }))) return;
    const r = await attempt(() => call('prAction', { pr, action, confirmed: Boolean(ask) }));
    if (r) toast('ok', r.message);
  };

  return (
    <>
    <Menu label="Agents" title="Agents and git actions">
      {(close) => (
        <>
          <h6>Agents</h6>
          <MenuItem
            title="Start review"
            hint={engine ? (scenario ? `Claudestrator: ${scenario.label}.` : 'Claudestrator has no scenario for pull requests.') : tools.claude ? 'Reads the diff and reports; changes nothing.' : 'Needs Claude Code or Claudestrator.'}
            disabled={engine ? !scenario : !tools.claude}
            onClick={() => void start('review', close)}
          />
          <MenuItem
            title="Fix failed checks"
            hint={pr.checks !== 'failing' ? 'No check fails.' : pr.fork ? 'In a fork: githor cannot push.' : fixViaEngine ? 'Claudestrator scenario; you confirm the push.' : noLocal || 'In a worktree; you confirm the push.'}
            disabled={pr.checks !== 'failing' || pr.fork || !canRun || (!fixViaEngine && (!pr.local || !tools.claude))}
            onClick={() => void start('fix-checks', close)}
          />
          <MenuItem
            title="Write description…"
            hint={tools.claude ? 'From the diff; you edit it before it goes out.' : 'Needs Claude Code.'}
            disabled={!tools.claude}
            onClick={() => {
              close();
              setDescribe(true);
            }}
          />
          <MenuItem
            title="Resolve merge conflict and push"
            hint={pr.merge !== 'conflicting' ? 'No conflicts with its base.' : pr.fork ? 'In a fork: githor cannot push.' : noLocal || `Merges ${pr.base} in a worktree; you confirm the push.`}
            disabled={pr.merge !== 'conflicting' || pr.fork || !pr.local || !tools.claude}
            onClick={() => void start('resolve-conflict', close)}
          />
          {engine && reviewScenarios.length > 1 && (
            <div class="menu-fields" style={{ gridTemplateColumns: '1fr' }}>
              <div class="field">
                <label>Review scenario</label>
                <select class="input" value={scenario?.id ?? ''} onChange={(e) => setPrefs({ ...prefs, scenario: e.currentTarget.value })}>
                  {reviewScenarios.map((s) => (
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
          <h6>Git</h6>
          <MenuItem title="Checkout locally" hint={pr.local ? `${pr.head} in ${pr.local}` : noLocal} disabled={!pr.local} onClick={() => void act('checkout', close)} />
          <MenuItem title="Update branch" hint={`Merges ${pr.base} in, on GitHub.`} onClick={() => void act('update-branch', close, `Merge ${pr.base} into ${pr.head} on GitHub?`)} />
          <MenuItem title="Re-run failed checks" hint={pr.checks === 'failing' ? 'The failed jobs, again.' : 'No check fails.'} disabled={pr.checks !== 'failing'} onClick={() => void act('rerun-failed', close, 'Re-run the failed checks?')} />
          {pr.draft ? (
            <MenuItem title="Ready for review" hint="Reviewers are notified." onClick={() => void act('ready', close, 'Mark it ready for review?')} />
          ) : (
            <MenuItem title="Convert to draft" onClick={() => void act('draft', close, 'Convert it to a draft?')} />
          )}
          <MenuItem
            title="Copy link"
            onClick={() => {
              close();
              copy(pr.url);
            }}
          />
        </>
      )}
    </Menu>
    {describe && <DescribeDialog pr={pr} onClose={() => setDescribe(false)} />}
    </>
  );
}

const CHECK_FILTERS: [string, string][] = [
  ['any', 'any'],
  ['passing', 'passing'],
  ['failing', 'failing'],
  ['pending', 'running'],
  ['none', 'none'],
];

export function Pulls({ tools }: { tools: Tools }) {
  const [tab, setTab] = useState<PrTab>(() => (sessionStorage.getItem('githor-tab') as PrTab | null) ?? 'mine');
  const [data, setData] = useState<{ counts: Record<PrTab, number>; total: number; items: PullRequest[]; owners: string[]; at: string } | null>(null);
  const [loading, setLoading] = useState(false);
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

  const latest = useRef(0);
  const load = useCallback(
    async (refresh: boolean) => {
      // Only the last request is shown: an answer for the tab left a moment ago would put its list under this one.
      const mine = ++latest.current;
      setLoading(true);
      try {
        const got = await call('pulls', { tab, refresh });
        if (mine !== latest.current) return;
        setData(got);
        setError(null);
      } catch (e) {
        if (mine === latest.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mine === latest.current) setLoading(false);
      }
    },
    [tab]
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
    const key = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
      if (!typing && e.key === 'r' && !e.metaKey && !e.ctrlKey) void load(true);
    };
    document.addEventListener('keydown', key);
    // Another account sees other pull requests (assigned to it, asking its review).
    const offAccount = accountChanged.on(() => void load(false));
    return () => {
      clearInterval(t);
      document.removeEventListener('keydown', key);
      offAccount();
    };
  }, [load]);

  const items = data?.items ?? [];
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

  return (
    <div class="card">
      <div class="head">
        <h1>Pull requests</h1>
        <AccountChip />
        <span class="grow" />
        <input class="input search" placeholder="Search title, repo, author…  ( / )" value={q} onInput={(e) => setQ(e.currentTarget.value)} data-search />
        {loading ? <span class="spinner" /> : data && <span class="updated">Updated {clock(data.at)}</span>}
        <button class="btn" onClick={() => void load(true)} disabled={loading} title="Search again (r)">
          <Icon name="refresh" />
          Refresh
        </button>
      </div>
      {!tools.gh.ok && <div class="banner bad">GitHub CLI: {tools.gh.error ?? 'not signed in'}. Run gh auth login in a terminal, then Refresh.</div>}
      <div class="segments" role="tablist">
        {TAB_NAMES.map(([id, name]) => (
          <button key={id} class="segment" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {name}
            <span class="count">{data ? data.counts[id] : '·'}</span>
          </button>
        ))}
      </div>
      <div class="filters">
        <div class="field">
          <label>Repository</label>
          <select class="input" value={repo} onChange={(e) => setRepo(e.currentTarget.value)}>
            <option value="">all</option>
            {repos.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        <div class="field">
          <label>Checks</label>
          <select class="input" value={checks} onChange={(e) => setChecks(e.currentTarget.value)}>
            {CHECK_FILTERS.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <input class="input" placeholder="Author" value={author} onInput={(e) => setAuthor(e.currentTarget.value)} style={{ width: '170px' }} />
        <input class="input" placeholder="Labels: bug, hotfix" value={labels} onInput={(e) => setLabels(e.currentTarget.value)} style={{ width: '190px' }} />
        <label class="check">
          <input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.currentTarget.checked)} />
          Include drafts
        </label>
        <label class="check boxed">
          <input type="checkbox" checked={conflicts} onChange={(e) => setConflicts(e.currentTarget.checked)} />
          With conflicts
        </label>
      </div>
      {error && <div class="banner bad">{error}</div>}
      <table class="table">
        <thead>
          <tr>
            <th>Repository</th>
            <th>Pull request</th>
            <th>Author</th>
            <th>Review</th>
            <th>Checks</th>
            <th>Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {!data &&
            !error &&
            [0, 1, 2, 3].map((i) => (
              <tr class="skeleton" key={i}>
                {[0, 1, 2, 3, 4, 5, 6].map((j) => (
                  <td key={j} />
                ))}
              </tr>
            ))}
          {data && !shown.length && (
            <tr class="empty">
              <td colSpan={7}>{items.length ? 'No pull request matches the filters.' : 'No open pull request here.'}</td>
            </tr>
          )}
          {shown.map((pr) => (
            <tr class="data" key={`${pr.owner}/${pr.repo}#${pr.number}`}>
              <td class="mono muted nowrap">{pr.repo}</td>
              <td>
                <a class="pr-title" onClick={() => openLink(pr.url)} title={`${pr.head} → ${pr.base}`}>
                  <span class="num">#{pr.number}</span>
                  {pr.title}
                </a>
                {pr.labels.map((l) => (
                  <span class="label" key={l}>
                    {l}
                  </span>
                ))}
              </td>
              <td class="muted nowrap">{pr.author}</td>
              <td>
                <ReviewBadge pr={pr} />
              </td>
              <td>
                <ChecksBadge checks={pr.checks} merge={pr.merge} />
              </td>
              <td class="muted nowrap" title={pr.updatedAt}>
                {ago(pr.updatedAt)}
              </td>
              <td class="actions">
                <div class="row">
                  <AgentsMenu pr={pr} tools={tools} scenarios={scenarios} prefs={prefs} setPrefs={setPrefs} />
                  <button class="btn sm icon" onClick={() => openLink(pr.url)} title="Open on GitHub" aria-label="Open on GitHub">
                    <Icon name="external" size={14} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data && (
        <div class="foot">
          Showing {shown.length} of {data.items.length}
          {data.total > data.items.length ? ` (GitHub has ${data.total}; the first ${data.items.length} are listed)` : ''} open PRs · GitHub search, {data.owners.join(', ')}
        </div>
      )}
    </div>
  );
}
