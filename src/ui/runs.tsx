// The agents' runs, as cards under a page's table: what each does, a log that follows it, and the push to confirm.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

import type { PullRequest, Run } from '../shared/api';
import { call, embedded, openLink, startItem } from './api';
import { ago, attempt, confirm, Icon, runStarted, toast } from './components';
import { newsChanged } from './host';

const DOING: Record<Run['kind'], string> = { review: 'Reviewing', 'fix-checks': 'Fixing the checks of', 'resolve-conflict': 'Resolving conflicts on', rebase: 'Rebasing' };
const MADE: Record<Run['kind'], string> = { review: 'Reviewed', 'fix-checks': 'Fixed the checks of', 'resolve-conflict': 'Resolved the conflicts on', rebase: 'Rebased' };
const DID: Record<Run['kind'], string> = { review: 'Review of', 'fix-checks': 'Checks of', 'resolve-conflict': 'Conflicts on', rebase: 'Rebase of' };

/** What a run works on, in a few words: its pull request, or the branch of a checkout. */
const subject = (r: Run): string => (r.pr ? `${r.pr.repo} #${r.pr.number}` : r.branch ? `${r.branch.name} in ${r.branch.repo}` : r.id);

const isActive = (r: Run): boolean => r.state === 'running' || r.state === 'awaiting-push';
/** The run at work on a pull request, or whose change of it waits for your push. */
export const runOn = (runs: readonly Run[], pr: PullRequest): Run | undefined => runs.find((r) => isActive(r) && r.pr?.owner === pr.owner && r.pr.repo === pr.repo && r.pr.number === pr.number);
/** What it is at, for a row of the table. */
export const runLine = (r: Run): string => (r.state === 'awaiting-push' ? 'Waits for your push' : r.kind === 'review' ? 'Being reviewed' : r.kind === 'fix-checks' ? 'Fixing the checks' : 'Resolving conflicts');
const LOG_KEEP = 300_000;

function Log({ id, live, state }: { id: string; live: boolean; state: string }) {
  const [text, setText] = useState('');
  const next = useRef(0);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    next.current = 0;
    setText('');
    let stop = false;
    const read = async (): Promise<void> => {
      const part = await call('runLog', { id, from: next.current }).catch(() => null);
      if (stop || !part) return;
      next.current = part.next;
      if (part.text) setText((t) => (t + part.text).slice(-LOG_KEEP));
    };
    void read();
    const t = live ? setInterval(() => void read(), 1000) : null;
    return () => {
      stop = true;
      if (t) clearInterval(t);
    };
  }, [id, live, state]);
  useEffect(() => {
    const el = pre.current;
    // Kept at its end while you are there; left where you scrolled to otherwise.
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre class="log" ref={pre}>
      {text || 'Nothing yet.'}
    </pre>
  );
}

export interface RunsState {
  runs: Run[];
  /** The run whose card is shown open, by its id. */
  watched: string | null;
  watch: (id: string | null) => void;
}

/** The runs as the server has them, read again while the page is looked at. */
export function useRuns(): RunsState {
  const [runs, setRuns] = useState<Run[]>([]);
  const [watched, setWatched] = useState<string | null>(startItem.startsWith('run:') ? startItem.slice(4) : null);

  useEffect(() => {
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    let toPush = 0;
    // Often while a run works or waits for its push, seldom otherwise, and never in a hidden tab (each read may ask
    // Claudestrator for its tasks).
    const load = async (): Promise<void> => {
      clearTimeout(t);
      if (stop) return;
      const r = document.visibilityState === 'visible' ? await call('runs', {}).catch(() => null) : null;
      if (stop) return;
      if (r) setRuns(r);
      const waiting = r ? r.filter((x) => x.state === 'awaiting-push').length : toPush;
      if (waiting !== toPush) newsChanged();
      toPush = waiting;
      t = setTimeout(() => void load(), (r ?? []).some(isActive) ? 2000 : 15_000);
    };
    const shown = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    document.addEventListener('visibilitychange', shown);
    const off = runStarted.on((id) => {
      setWatched(id);
      void load();
    });
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener('visibilitychange', shown);
      off();
    };
  }, []);
  const watch = useCallback((id: string | null) => setWatched(id), []);
  return { runs, watched, watch };
}

/** How far it is: read and prepared, worked on, pushed or reported. */
function Way({ run }: { run: Run }) {
  const at: Record<Run['state'], [string, string, string]> = { running: ['ok', 'run', ''], 'awaiting-push': ['ok', 'ok', 'you'], done: ['ok', 'ok', 'ok'], failed: ['ok', 'bad', ''], stopped: ['ok', 'off', ''] };
  return (
    <span class="way" aria-hidden="true">
      {at[run.state].map((c, i) => (
        <i class={c} key={i} />
      ))}
    </span>
  );
}

const TITLE_END: Partial<Record<Run['state'], string>> = { done: 'done', failed: 'failed', stopped: 'stopped' };

function RunCard({ run: r, open, watch }: { run: Run; open: boolean; watch: (id: string | null) => void }) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) card.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  const push = async (): Promise<void> => {
    const yes = r.force
      ? await confirm({
          title: `Replace ${r.branch?.name ?? 'the branch'} on origin?`,
          body: (
            <>
              <p>The rebased branch replaces the one on origin. Every commit origin had on it is rebased here, so none is dropped; the forced push carries a lease and is refused if anyone pushed to it since. Whoever has it checked out will need to reset to it.</p>
              <pre>{r.pending ?? ''}</pre>
            </>
          ),
          ok: 'Force-push',
          danger: true,
        })
      : await confirm({ title: `Push to ${subject(r)}?`, body: <><p>{r.pr?.title}</p><pre>{r.pending ?? ''}</pre></>, ok: 'Push' });
    if (!yes) return;
    const done = await attempt(() => call('pushRun', { id: r.id, confirmed: true }));
    if (done) toast(done.state === 'done' ? 'ok' : 'bad', `${subject(r)}: ${done.status}`);
    newsChanged();
  };
  const dismiss = async (): Promise<void> => {
    if (r.state === 'awaiting-push' && !(await confirm({ title: 'Discard this change?', body: <p>The commit the agent made is not pushed; dismissing it deletes its worktree.</p>, ok: 'Discard', danger: true }))) return;
    await attempt(() => call('dismissRun', { id: r.id }));
    if (open) watch(null);
    newsChanged();
  };
  const openTask = (): void => {
    if (r.taskId) window.parent.postMessage({ type: 'claudestrator:open-task', taskId: r.taskId }, '*');
  };
  const title = isActive(r) ? `${(r.state === 'running' ? DOING : MADE)[r.kind]} ${subject(r)}` : `${DID[r.kind]} ${subject(r)}: ${TITLE_END[r.state] ?? r.state}`;

  return (
    <article class={`run ${r.state} ${open && r.engine === 'claude' ? 'open' : ''}`} ref={card}>
      <div class="run-row">
        <Way run={r} />
        <div class="grow">
          <b>{r.pr ? <a onClick={() => openLink(r.pr!.url)}>{title}</a> : title}</b>
          <span title={r.status}>
            {r.engine === 'claudestrator' ? `Claudestrator ${r.taskId ?? ''} · ` : ''}
            {r.status}
            {r.state === 'running' && r.kind !== 'review' && r.engine === 'claude' ? '. In a worktree of its own; it pushes when you confirm' : ''} · {ago(r.startedAt)}
          </span>
        </div>
        {r.engine === 'claudestrator' && embedded && r.taskId && (
          <button class="btn sm" onClick={openTask}>
            Open the task
          </button>
        )}
        {r.engine === 'claude' && (
          <button class="btn sm" aria-pressed={open} onClick={() => watch(open ? null : r.id)}>
            {open ? 'Hide the log' : r.state === 'running' ? 'Watch' : 'Log'}
          </button>
        )}
        {r.state === 'awaiting-push' && (
          <button class="btn sm you" onClick={() => void push()}>
            {r.force ? 'Force-push…' : 'Push…'}
          </button>
        )}
        {r.state === 'running' ? (
          <button class="btn ghost sm" onClick={() => void attempt(() => call('stopRun', { id: r.id }))}>
            Stop
          </button>
        ) : (
          <button class="btn ghost sm icon" title="Dismiss" aria-label="Dismiss" onClick={() => void dismiss()}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {open && r.engine === 'claude' && <Log id={r.id} live={r.state === 'running'} state={r.state} />}
    </article>
  );
}

/** What waits for your push first, then what works; the finished ones behind their number. */
export function Runs({ runs, watched, watch }: RunsState) {
  const [all, setAll] = useState(false);
  const active = [...runs.filter((r) => r.state === 'awaiting-push'), ...runs.filter((r) => r.state === 'running')];
  const ended = runs.filter((r) => !isActive(r));
  const shown = [...active, ...ended.filter((r) => all || r.id === watched)];
  return (
    <>
      {shown.map((r) => (
        <RunCard key={r.id} run={r} open={watched === r.id} watch={watch} />
      ))}
      {ended.length > 0 && (
        <button class="btn ghost sm runs-ended" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Hide the finished runs' : `${ended.length} finished run${ended.length === 1 ? '' : 's'}`}
        </button>
      )}
    </>
  );
}
