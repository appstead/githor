// Checkouts: every repository of the root folder in a row; opened, its branches.
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';

import type { Branch, CleanCandidate, Repo, RepoOutcome } from '../shared/api';
import { call } from './api';
import { AccountChip } from './account';
import { CommitDialog, CreatePrDialog } from './authoring';
import { attempt, clock, confirm, copy, Dialog, Icon, runStarted, toast } from './components';
import { usePrefs } from './prefs';

function changesText(r: Repo): string {
  const c = r.changes;
  const parts = [c.conflicted && `${c.conflicted} conflicted`, c.staged && `${c.staged} staged`, c.modified && `${c.modified} modified`, c.untracked && `${c.untracked} untracked`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'clean';
}

function Sync({ ahead, behind, gone, upstream }: { ahead: number; behind: number; gone: boolean; upstream: string | null }) {
  if (gone) return <span class="sync faint" title="Its upstream was deleted: the pull request was likely merged">[gone]</span>;
  if (!upstream) return <span class="sync faint" title="No upstream branch">—</span>;
  return (
    <span class="sync" title={`${ahead} to push, ${behind} to pull from ${upstream}`}>
      <span class={ahead ? 'ahead' : ''}>↑{ahead}</span> <span class={behind ? 'behind' : ''}>↓{behind}</span>
    </span>
  );
}

/** Many repositories' outcomes, as one toast: what failed is listed. */
function report(what: string, out: RepoOutcome[]): void {
  const failed = out.filter((o) => !o.ok);
  if (!failed.length) toast('ok', `${what}: ${out.length} repositor${out.length === 1 ? 'y' : 'ies'}`);
  else toast('bad', `${what}: ${failed.length} of ${out.length} failed`, failed.map((f) => `${f.repo}: ${f.message}`));
}

function Branches({ repo, at, onChanged }: { repo: Repo; at: string; onChanged: () => void }) {
  const [list, setList] = useState<Branch[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [prFrom, setPrFrom] = useState<string | null>(null);
  const [prefs] = usePrefs();
  const load = useCallback(() => void attempt(() => call('branches', { repo: repo.name })).then((b) => b && setList(b)), [repo.name]);
  // Read again with each read of the checkouts (Refresh, a fetch, back to the window).
  useEffect(load, [load, at]);

  const checkout = async (b: Branch): Promise<void> => {
    setBusy(b.name);
    const r = await attempt(() => call('checkout', { repo: repo.name, branch: b.name }));
    setBusy(null);
    if (r) toast(r.ok ? 'ok' : 'bad', `${repo.name}: ${r.message}`);
    onChanged();
  };
  const remove = async (b: Branch): Promise<void> => {
    const sure = await confirm({ title: `Delete ${b.name}?`, body: <p>From {repo.name}. {b.merged ? 'It is merged into the default branch: nothing is lost.' : b.gone ? 'Its upstream is gone; commits only on this branch would be lost.' : 'Commits only on this branch would be lost.'}</p>, ok: 'Delete', danger: true });
    if (!sure) return;
    setBusy(b.name);
    let r = await attempt(() => call('deleteBranch', { repo: repo.name, branch: b.name, force: false, confirmed: true }));
    if (r && r.unmerged && (await confirm({ title: `${b.name} is not merged`, body: <p>It has commits that are in no other branch. Delete it anyway? They can only be found again through the reflog.</p>, ok: 'Delete anyway', danger: true }))) {
      r = await attempt(() => call('deleteBranch', { repo: repo.name, branch: b.name, force: true, confirmed: true }));
    }
    setBusy(null);
    if (r) toast(r.ok ? 'ok' : 'bad', `${repo.name}: ${r.message}`);
    load();
  };

  const rebase = async (b: Branch): Promise<void> => {
    const onto = repo.defaultBranch ?? 'main';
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
  const github = repo.remote?.host === 'github.com';

  if (!list) return <div class="branches muted small">Reading branches…</div>;
  return (
    <div class="branches">
      {list.map((b) => (
        <div class="branch" key={b.name}>
          <span class="name">{b.name}</span>
          {b.current && <span class="badge info plain">current</span>}
          {b.gone && <span class="badge warn plain">gone</span>}
          {b.merged && !b.current && <span class="badge ok plain">merged</span>}
          {!b.gone && b.upstream && (b.ahead || b.behind) ? <Sync ahead={b.ahead} behind={b.behind} gone={false} upstream={b.upstream} /> : null}
          <span class="grow" />
          {busy === b.name && <span class="spinner" />}
          <button class="btn ghost sm" onClick={() => copy(b.name)}>
            Copy name
          </button>
          {b.name !== repo.defaultBranch && !b.merged && (
            <>
              {github && (
                <button class="btn sm" onClick={() => setPrFrom(b.name)} title={`A pull request of ${b.name} into ${repo.defaultBranch ?? 'the default branch'}`}>
                  <Icon name="pull" size={13} />
                  Pull request…
                </button>
              )}
              <button class="btn sm" disabled={busy !== null} onClick={() => void rebase(b)} title={`Onto origin's ${repo.defaultBranch ?? 'default branch'}, conflicts resolved by Claude Code`}>
                Rebase…
              </button>
            </>
          )}
          {!b.current && (
            <>
              <button class="btn sm" disabled={busy !== null} onClick={() => void checkout(b)}>
                Checkout
              </button>
              <button class="btn sm danger" disabled={busy !== null} onClick={() => void remove(b)}>
                Delete…
              </button>
            </>
          )}
        </div>
      ))}
      {prFrom && <CreatePrDialog repo={repo} branch={prFrom} onClose={() => setPrFrom(null)} />}
    </div>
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

export function Checkouts({ root }: { root: string }) {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [at, setAt] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [clean, setClean] = useState<CleanCandidate[] | null>(null);

  const load = useCallback(async () => {
    const r = await attempt(() => call('checkouts', {}));
    if (r) {
      setRepos(r.repos);
      setAt(r.at);
    }
  }, []);
  useEffect(() => void load(), [load]);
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
  const update = async (r: Repo): Promise<void> => {
    setBusy((b) => new Set(b).add(r.name));
    const out = await attempt(() => call('updateRepo', { repo: r.name }));
    setBusy((b) => {
      const n = new Set(b);
      n.delete(r.name);
      return n;
    });
    if (out) toast(out.ok ? 'ok' : 'bad', `${r.name}: ${out.message}`);
    await load();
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
  const dirty = (repos ?? []).filter((r) => changesText(r) !== 'clean').length;

  return (
    <div class="card">
      <div class="head">
        <h1>Checkouts</h1>
        <span class="path">{root}</span>
        <AccountChip />
        <span class="grow" />
        {bulk ? (
          <span class="row muted small">
            <span class="spinner" />
            {bulk}…
          </span>
        ) : (
          at && <span class="updated">Updated {clock(at)}</span>
        )}
        <button class="btn" disabled={bulk !== null} onClick={() => void many('Fetched', () => call('fetchAll', {}))}>
          Fetch all
        </button>
        <button class="btn" disabled={bulk !== null} onClick={() => void many('Updated default branches', () => call('updateMain', {}))} title="Fast-forwards each repository's default branch to origin's">
          Update main
        </button>
        <button class="btn" disabled={bulk !== null} onClick={() => void startClean()}>
          Clean merged branches
        </button>
        <button class="btn" disabled={bulk !== null} onClick={() => void load()}>
          <Icon name="refresh" />
          Refresh
        </button>
      </div>
      <div class="filters">
        <input class="input search" placeholder="Filter repositories and branches" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} data-search />
        <span class="muted small">
          {repos ? `${repos.length} repositories${dirty ? ` · ${dirty} with changes` : ''}` : ''}
        </span>
      </div>
      <table class="table">
        <thead>
          <tr>
            <th>Repository</th>
            <th>Branch</th>
            <th>Sync</th>
            <th>Changes</th>
            <th />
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
            <RepoRows key={r.name} r={r} at={at} open={open === r.name} busy={busy.has(r.name)} onFold={() => setOpen(open === r.name ? null : r.name)} onUpdate={() => void update(r)} onChanged={() => void load()} />
          ))}
        </tbody>
      </table>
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

function RepoRows({ r, at, open, busy, onFold, onUpdate, onChanged }: { r: Repo; at: string; open: boolean; busy: boolean; onFold: () => void; onUpdate: () => void; onChanged: () => void }) {
  const changes = changesText(r);
  const [committing, setCommitting] = useState(false);
  const openIn = (app: 'finder' | 'terminal' | 'editor'): void => void attempt(() => call('open', { repo: r.name, app }));
  return (
    <>
      <tr class={`data ${open ? 'open' : ''}`}>
        <td>
          <button class="fold" aria-expanded={open} onClick={onFold}>
            <Icon name="chevron" size={14} />
            {r.name}
          </button>
        </td>
        <td class="branch-col">
          <span class="mono ellipsis" style={{ display: 'block' }} title={r.branch ?? `detached at ${r.head}`}>
            {r.error ? <span class="badge bad plain">{r.error}</span> : (r.branch ?? `(${r.head})`)}
          </span>
        </td>
        <td>
          <Sync ahead={r.ahead} behind={r.behind} gone={r.gone} upstream={r.upstream} />
        </td>
        <td class={changes === 'clean' ? 'faint' : r.changes.conflicted ? '' : 'muted'}>{r.changes.conflicted ? <span class="badge bad plain">{changes}</span> : changes}</td>
        <td class="actions">
          <div class="row">
            {changes !== 'clean' && !r.error && (
              <button class="btn sm" onClick={() => setCommitting(true)} title="Pick the files, write the message (with AI if you like), commit">
                Commit…
              </button>
            )}
            <button class="btn sm" disabled={busy || !r.upstream || r.gone} onClick={onUpdate} title={r.gone ? 'Its upstream is gone' : !r.upstream ? 'No upstream' : `Fast-forward ${r.branch ?? ''} to ${r.upstream}`}>
              {busy && <span class="spinner" />}Update
            </button>
            <button class="btn ghost sm" onClick={() => openIn('finder')}>
              Finder
            </button>
            <button class="btn ghost sm" onClick={() => openIn('terminal')}>
              Terminal
            </button>
            <button class="btn ghost sm icon" onClick={() => openIn('editor')} title="Open in the editor" aria-label="Open in the editor">
              <Icon name="code" />
            </button>
          </div>
        </td>
      </tr>
      {open && (
        <tr class="sub">
          <td colSpan={5}>
            <Branches repo={r} at={at} onChanged={onChanged} />
          </td>
        </tr>
      )}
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
    </>
  );
}
