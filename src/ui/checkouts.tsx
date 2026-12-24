// Checkouts: every repository of the root folder in a row; opened, its branches.
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';

import type { Branch, CleanCandidate, Repo, RepoOutcome } from '../shared/api';
import { call, embedded } from './api';
import { CommitDialog, CreatePrDialog } from './authoring';
import { ago, attempt, confirm, copy, Dialog, Icon, Menu, MenuItem, reload, runStarted, toast } from './components';
import { newsChanged } from './host';
import { usePrefs } from './prefs';
import { Runs, type RunsState } from './runs';

function changesText(r: Repo): string {
  const c = r.changes;
  const parts = [c.conflicted && `${c.conflicted} conflicted`, c.staged && `${c.staged} staged`, c.modified && `${c.modified} modified`, c.untracked && `${c.untracked} untracked`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Clean';
}

const isDirty = (r: Repo): boolean => Object.values(r.changes).some((n) => n > 0);
const commits = (n: number): string => `${n} commit${n === 1 ? '' : 's'}`;

function Sync({ ahead, behind, gone, upstream }: { ahead: number; behind: number; gone: boolean; upstream: string | null }) {
  if (gone) return <span class="faint" title="Its upstream was deleted: the pull request was likely merged">No branch there</span>;
  if (!upstream) return <span class="faint" title="No upstream branch">Not pushed</span>;
  return (
    <span class="sync" title={`${ahead} to push, ${behind} to pull from ${upstream}`}>
      <span class={ahead ? 'ahead' : ''}>↑ {ahead}</span> <span class={behind ? 'behind' : ''}>↓ {behind}</span>
    </span>
  );
}

/** Many repositories' outcomes, as one toast: what failed is listed. */
function report(what: string, out: RepoOutcome[]): void {
  const failed = out.filter((o) => !o.ok);
  if (!failed.length) toast('ok', `${what}: ${out.length} repositor${out.length === 1 ? 'y' : 'ies'}`);
  else toast('bad', `${what}: ${failed.length} of ${out.length} failed`, failed.map((f) => `${f.repo}: ${f.message}`));
}

/** A repository's branches, as rows under its own. */
function Branches({ repo, at, onChanged }: { repo: Repo; at: string; onChanged: () => void }) {
  const [list, setList] = useState<Branch[] | null>(null);
  const load = useCallback(() => void attempt(() => call('branches', { repo: repo.name })).then((b) => b && setList(b)), [repo.name]);
  // Read again with each read of the checkouts (Refresh, a fetch, back to the window).
  useEffect(load, [load, at]);
  if (!list) {
    return (
      <tr class="branch">
        <td colSpan={5} class="faint">
          Reading branches…
        </td>
      </tr>
    );
  }
  return (
    <>
      {list.map((b) => (
        <BranchRow key={b.name} repo={repo} b={b} load={load} onChanged={onChanged} />
      ))}
    </>
  );
}

function BranchRow({ repo, b, load, onChanged }: { repo: Repo; b: Branch; load: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  const [prefs] = usePrefs();
  const onto = repo.defaultBranch ?? 'main';

  const checkout = async (): Promise<void> => {
    setBusy(true);
    const r = await attempt(() => call('checkout', { repo: repo.name, branch: b.name }));
    setBusy(false);
    if (r) toast(r.ok ? 'ok' : 'bad', `${repo.name}: ${r.message}`);
    onChanged();
  };
  const remove = async (): Promise<void> => {
    const only = b.unique === null ? 'commits only on this branch' : b.unique === 0 ? '' : `${commits(b.unique)} only on this branch`;
    const loses = b.merged ? 'It is merged into the default branch: nothing is lost.' : !b.gone ? 'Commits only on this branch would be lost.' : only ? `It is gone from GitHub; ${only} would be lost.` : 'It is gone from GitHub, and its changes are all in the default branch.';
    if (!(await confirm({ title: `Delete ${b.name}?`, body: <p>From {repo.name}. {loses}</p>, ok: 'Delete', danger: true }))) return;
    setBusy(true);
    let r = await attempt(() => call('deleteBranch', { repo: repo.name, branch: b.name, force: false, confirmed: true }));
    if (r && r.unmerged && (await confirm({ title: `${b.name} is not merged`, body: <p>It has commits that are in no other branch. Delete it anyway? They can only be found again through the reflog.</p>, ok: 'Delete anyway', danger: true }))) {
      r = await attempt(() => call('deleteBranch', { repo: repo.name, branch: b.name, force: true, confirmed: true }));
    }
    setBusy(false);
    if (r) toast(r.ok ? 'ok' : 'bad', `${repo.name}: ${r.message}`);
    load();
  };
  const rebase = async (): Promise<void> => {
    const sure = await confirm({
      title: `Rebase ${b.name} onto ${onto}?`,
      body: (
        <p>
          Onto origin's {onto}, in a worktree of its own: your working tree is not touched{b.current ? ' until the end, when it follows the rebased branch' : ''}. Claude Code ({prefs.model}, {prefs.effort}) resolves conflicts commit by commit. {b.upstream && !b.gone ? `${b.name} on origin is replaced only once you confirm the push.` : ''}
        </p>
      ),
      ok: 'Rebase',
    });
    if (!sure) return;
    const run = await attempt(() => call('rebase', { repo: repo.name, branch: b.name, options: { model: prefs.model, effort: prefs.effort } }));
    if (run) runStarted.emit(run.id);
  };
  const openTask = (): void => window.parent.postMessage({ type: 'claudestrator:open-task', taskId: b.task?.id }, '*');

  const own = b.name !== repo.defaultBranch && !b.merged;
  const canPr = own && repo.remote?.host === 'github.com';
  // A branch whose work ended: what is left is to leave it, or delete it.
  const over = !b.current && (b.merged || b.gone);

  return (
    <tr class="branch">
      <td colSpan={2}>
        <span class="branch-name">
          <Icon name="branch" size={15} />
          <span class="mono ellipsis" title={b.name}>
            {b.name}
          </span>
          {b.current && <span class="badge info">Here now</span>}
          {b.task && (
            <span class="badge you" title={b.task.title}>
              Task <span class="ellipsis">{b.task.id}</span>
            </span>
          )}
          {b.merged && !b.current && <span class="badge ok">Merged</span>}
          {b.gone && <span class="badge warn">Gone from GitHub</span>}
        </span>
      </td>
      <td class="muted">{b.gone && !b.merged && b.unique !== null ? (b.unique ? `${commits(b.unique)} only here` : 'Nothing only here') : ''}</td>
      <td>
        {!b.gone && <Sync ahead={b.ahead} behind={b.behind} gone={false} upstream={b.upstream} />}
      </td>
      <td class="actions">
        <div class="row">
          {busy && <span class="spinner" />}
          {b.task && embedded ? (
            <button class="btn sm" onClick={openTask}>
              Open the task
            </button>
          ) : (
            canPr &&
            !over && (
              <button class="btn sm" onClick={() => setPrOpen(true)} title={`A pull request of ${b.name} into ${onto}`}>
                Open a pull request
              </button>
            )
          )}
          {own && !over && (
            <button class="btn ghost sm" disabled={busy} onClick={() => void rebase()} title={`Onto origin's ${onto}, conflicts resolved by Claude Code`}>
              Rebase
            </button>
          )}
          {(over || (!own && !b.current)) && (
            <button class="btn ghost sm" disabled={busy} onClick={() => void checkout()}>
              Switch to it
            </button>
          )}
          {over && (
            <button class="btn ghost sm danger" disabled={busy} onClick={() => void remove()}>
              Delete
            </button>
          )}
          <Menu look="dots" label={<Icon name="dots" />} title={`More for ${b.name}`}>
            {(close) => {
              const then = (fn: () => void) => (): void => (close(), fn());
              return (
                <>
                  <MenuItem title="Switch to it" hint={b.current ? 'You are on it.' : 'Checked out here; uncommitted changes that are in the way stop it.'} disabled={b.current || busy} onClick={then(() => void checkout())} />
                  <MenuItem title="Copy its name" onClick={then(() => copy(b.name))} />
                  {canPr && <MenuItem title="Open a pull request…" hint={`Into ${onto}; you edit the title and description.`} onClick={then(() => setPrOpen(true))} />}
                  {own && <MenuItem title="Rebase…" hint={`Onto origin's ${onto}, in a worktree of its own.`} disabled={busy} onClick={then(() => void rebase())} />}
                  <hr />
                  <MenuItem title="Delete…" hint={b.current ? 'You are on it.' : 'Only here; GitHub keeps its own.'} disabled={b.current || busy} onClick={then(() => void remove())} />
                </>
              );
            }}
          </Menu>
        </div>
        {prOpen && <CreatePrDialog repo={repo} branch={b.name} onClose={() => setPrOpen(false)} />}
      </td>
    </tr>
  );
}

function CleanDialog({ items, onClose, onDone }: { items: CleanCandidate[]; onClose: () => void; onDone: () => void }) {
  // Ticked: what deleting loses nothing of. A gone branch with commits only on it waits for your tick.
  const [picked, setPicked] = useState(() => new Set(items.filter((i) => i.why === 'merged' || i.unique === 0).map((i) => `${i.repo}\t${i.branch}`)));
  const [busy, setBusy] = useState(false);
  const key = (i: CleanCandidate): string => `${i.repo}\t${i.branch}`;
  const toggle = (i: CleanCandidate): void => {
    const next = new Set(picked);
    if (next.has(key(i))) next.delete(key(i));
    else next.add(key(i));
    setPicked(next);
  };
  const run = async (): Promise<void> => {
    setBusy(true);
    const out = await attempt(() => call('cleanBranches', { items: items.filter((i) => picked.has(key(i))), confirmed: true }));
    setBusy(false);
    if (out) report('Deleted branches', out);
    onDone();
  };
  return (
    <Dialog
      title="Clean merged branches"
      onClose={onClose}
      actions={
        <>
          <button class="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button class="btn danger" disabled={busy || !picked.size} onClick={() => void run()}>
            {busy && <span class="spinner" />}Delete {picked.size}
          </button>
        </>
      }
    >
      {items.length ? (
        <>
          <p>
            <b>Merged</b> branches are in their default branch: nothing is lost. <b>Gone</b> ones lost their upstream (usually a squash-merged pull request); the commits whose change is in no commit of the default branch are counted, and would be lost: such a branch is not ticked.
          </p>
          <ul class="pick-list">
            {items.map((i) => (
              <li key={key(i)}>
                <label class="row">
                  <input type="checkbox" checked={picked.has(key(i))} onChange={() => toggle(i)} />
                  <span class="faint">{i.repo}</span>
                  <span class="mono">{i.branch}</span>
                  <span class={`badge plain ${i.why === 'merged' || i.unique === 0 ? 'ok' : 'warn'}`}>{i.why}</span>
                  {i.why === 'gone' && <span class="small muted">{i.unique === null ? 'its own commits: unknown' : i.unique === 0 ? 'nothing only here' : `${i.unique} commit${i.unique === 1 ? '' : 's'} only here`}</span>}
                </label>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>No branch is merged or gone: nothing to clean.</p>
      )}
    </Dialog>
  );
}

export function Checkouts({ root, runs, onLoading }: { root: string; runs: RunsState; onLoading: (loading: boolean) => void }) {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [at, setAt] = useState('');
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [clean, setClean] = useState<CleanCandidate[] | null>(null);

  const load = useCallback(async () => {
    onLoading(true);
    const r = await attempt(() => call('checkouts', {}));
    onLoading(false);
    if (!r) return;
    setRepos(r.repos);
    setAt(r.at);
    setFetchedAt(r.fetchedAt);
  }, [onLoading]);
  useEffect(() => {
    void load();
    return reload.on(() => void load());
  }, [load]);
  useEffect(() => {
    // Back to the window after a while: what changed meanwhile, read again.
    const back = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [load]);

  const many = async (label: string, fn: () => Promise<RepoOutcome[]>): Promise<void> => {
    setBulk(label);
    const out = await attempt(fn);
    setBulk(null);
    if (out) report(label, out);
    await load();
  };
  const one = async (r: Repo, fn: () => Promise<RepoOutcome>): Promise<void> => {
    setBusy((b) => new Set(b).add(r.name));
    const out = await attempt(fn);
    setBusy((b) => {
      const n = new Set(b);
      n.delete(r.name);
      return n;
    });
    if (out) toast(out.ok ? 'ok' : 'bad', `${r.name}: ${out.message}`);
    await load();
  };
  const update = (r: Repo): Promise<void> => one(r, () => call('updateRepo', { repo: r.name }));
  const push = async (r: Repo): Promise<void> => {
    const what = r.upstream && !r.gone ? `${commits(r.ahead)} of ${r.branch}` : `${r.branch}, a branch GitHub does not have yet`;
    if (!(await confirm({ title: `Push ${r.branch} to origin?`, body: <p>From {r.name}: {what}. It is never forced.</p>, ok: 'Push' }))) return;
    await one(r, () => call('pushRepo', { repo: r.name, confirmed: true }));
    newsChanged();
  };
  const startClean = async (): Promise<void> => {
    setBulk('Looking for merged branches');
    const items = await attempt(() => call('cleanCandidates', {}));
    setBulk(null);
    if (items) setClean(items);
  };

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (repos ?? []).filter((r) => !q || r.name.toLowerCase().includes(q) || (r.branch ?? '').toLowerCase().includes(q));
  }, [repos, filter]);
  const dirty = (repos ?? []).filter(isDirty).length;

  return (
    <div class="page">
      <div class="toolbar">
        <label class="search">
          <Icon name="search" />
          <input placeholder="Find a repository" aria-label="Find a repository or branch" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} data-search title="By its name, or the branch it is on ( / )" />
        </label>
        {bulk ? (
          <span class="row muted">
            <span class="spinner" />
            {bulk}…
          </span>
        ) : (
          <span class="faint">{repos ? (fetchedAt ? `Fetched ${ago(fetchedAt)}` : 'Not fetched yet') : ''}</span>
        )}
        <span class="grow" />
        <button class="btn ghost" disabled={bulk !== null} onClick={() => void many('Fetched', () => call('fetchAll', {}))}>
          <Icon name="refresh" />
          Fetch all
        </button>
        <button class="btn ghost" disabled={bulk !== null} onClick={() => void startClean()}>
          <Icon name="clean" />
          Clean merged branches
        </button>
        <button class="btn" disabled={bulk !== null} onClick={() => void many('Updated default branches', () => call('updateMain', {}))} title="Fast-forwards each repository's default branch to origin's">
          <Icon name="download" />
          Update every main
        </button>
      </div>
      <table class="table checkouts">
        <thead>
          <tr>
            <th class="indent">Repository</th>
            <th>Branch</th>
            <th>Changes</th>
            <th>Sync</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {!repos &&
            [0, 1, 2, 3, 4].map((i) => (
              <tr class="skeleton" key={i}>
                <td />
                <td />
                <td />
                <td />
                <td />
              </tr>
            ))}
          {repos && !shown.length && (
            <tr class="empty">
              <td colSpan={5}>{repos.length ? 'Nothing matches the filter.' : `No git repository right under ${root}.`}</td>
            </tr>
          )}
          {shown.map((r) => (
            <RepoRows key={r.name} r={r} at={at} open={open === r.name} busy={busy.has(r.name)} onFold={() => setOpen(open === r.name ? null : r.name)} onUpdate={() => void update(r)} onPush={() => void push(r)} onChanged={() => void load()} />
          ))}
        </tbody>
      </table>
      {repos && (
        <p class="foot">
          {root} · {repos.length} repositor{repos.length === 1 ? 'y' : 'ies'}
          {dirty ? `, ${dirty} with changes` : ''}
        </p>
      )}
      <div class="cards">
        <Runs {...runs} />
        <article class="run note">
          <div class="run-row">
            <Icon name="shield" size={20} />
            <div class="grow">
              <b>A rebase works in a copy of its own</b>
              <span>Your files stay as they are until it is done, and nothing is pushed until you say so.</span>
            </div>
          </div>
        </article>
      </div>
      {clean && (
        <CleanDialog
          items={clean}
          onClose={() => setClean(null)}
          onDone={() => {
            setClean(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function RepoRows({ r, at, open, busy, onFold, onUpdate, onPush, onChanged }: { r: Repo; at: string; open: boolean; busy: boolean; onFold: () => void; onUpdate: () => void; onPush: () => void; onChanged: () => void }) {
  const dirty = isDirty(r);
  const [committing, setCommitting] = useState(false);
  const openIn = (app: 'finder' | 'terminal' | 'editor'): void => void attempt(() => call('open', { repo: r.name, app }));
  const tracked = Boolean(r.upstream) && !r.gone;
  const canPush = !r.error && r.branch !== null && r.remote !== null && !r.behind && (tracked ? r.ahead > 0 : r.branch !== r.defaultBranch && !r.gone);
  const canPull = !r.error && tracked && r.behind > 0 && !r.ahead;
  return (
    <>
      <tr class={`data ${open ? 'open' : ''}`}>
        <td>
          <button class="fold" aria-expanded={open} onClick={onFold}>
            <Icon name="chevron" size={16} />
            {r.name}
          </button>
        </td>
        <td class="branch-col">{r.error ? <span class="badge bad">{r.error}</span> : <span class="mono ellipsis" title={r.branch ?? `detached at ${r.head}`}>{r.branch ?? `(${r.head})`}</span>}</td>
        <td class="muted">{r.changes.conflicted ? <span class="badge bad">{changesText(r)}</span> : r.error ? '' : changesText(r)}</td>
        <td>{!r.error && <Sync ahead={r.ahead} behind={r.behind} gone={r.gone} upstream={r.upstream} />}</td>
        <td class="actions">
          <div class="row">
            {busy && <span class="spinner" />}
            {dirty && !r.error && (
              <button class="btn sm primary" onClick={() => setCommitting(true)} title="Pick the files, write the message (with AI if you like), commit">
                Commit
              </button>
            )}
            {canPush && (
              <button class="btn sm" disabled={busy} onClick={onPush}>
                Push
              </button>
            )}
            {canPull && (
              <button class="btn sm" disabled={busy} onClick={onUpdate} title={`Fast-forward ${r.branch ?? ''} to ${r.upstream ?? ''}`}>
                Pull {commits(r.behind)}
              </button>
            )}
            {tracked && r.ahead > 0 && r.behind > 0 && (
              <span class="state warn" title="Both here and origin have commits of their own: rebase or merge it before a push">
                Diverged
              </span>
            )}
            {!r.error && !dirty && tracked && !r.ahead && !r.behind && (
              <span class="state">
                <Icon name="check" size={15} />
                Up to date
              </span>
            )}
            <Menu look="dots" label={<Icon name="dots" />} title={`More for ${r.name}`}>
              {(close) => {
                const then = (fn: () => void) => (): void => (close(), fn());
                return (
                  <>
                    <MenuItem title="Open in the editor" onClick={then(() => openIn('editor'))} />
                    <MenuItem title="Show in Finder" onClick={then(() => openIn('finder'))} />
                    <MenuItem title="Open a terminal" onClick={then(() => openIn('terminal'))} />
                    <hr />
                    <MenuItem title="Update" hint={r.gone ? 'Its upstream is gone.' : !r.upstream ? 'No upstream.' : `Fetch, and fast-forward ${r.branch ?? ''} to ${r.upstream}.`} disabled={busy || !tracked} onClick={then(onUpdate)} />
                    {r.branch && <MenuItem title="Copy the branch's name" onClick={then(() => copy(r.branch!))} />}
                  </>
                );
              }}
            </Menu>
          </div>
          {committing && (
            <CommitDialog
              repo={r}
              onClose={() => setCommitting(false)}
              onDone={() => {
                setCommitting(false);
                onChanged();
              }}
            />
          )}
        </td>
      </tr>
      {open && <Branches repo={r} at={at} onChanged={onChanged} />}
    </>
  );
}
