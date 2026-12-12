// The agents' runs, at the bottom of the page: their state, a log that follows them, and the push to confirm.
import { useEffect, useRef, useState } from 'preact/hooks';

import type { Run } from '../shared/api';
import { call, embedded, openLink } from './api';
import { ago, attempt, confirm, Icon, runStarted, toast } from './components';

const KIND: Record<Run['kind'], string> = { review: 'Review', 'fix-checks': 'Fix failed checks', 'resolve-conflict': 'Resolve conflict', rebase: 'Rebase' };

/** What a run works on, in a few words: its pull request, or the branch of a checkout. */
const subject = (r: Run): string => (r.pr ? `${r.pr.repo}#${r.pr.number}` : r.branch ? `${r.branch.repo}: ${r.branch.name}` : r.id);
const LOG_KEEP = 300_000;

function StateBadge({ run }: { run: Run }) {
  switch (run.state) {
    case 'running':
      return (
        <span class="badge info plain">
          <span class="spinner" style={{ width: '10px', height: '10px', borderWidth: '1.5px' }} />
          running
        </span>
      );
    case 'awaiting-push':
      return <span class="badge warn">to push</span>;
    case 'done':
      return <span class="badge ok">done</span>;
    case 'failed':
      return <span class="badge bad">failed</span>;
    case 'stopped':
      return <span class="badge">stopped</span>;
    default: {
      const never: never = run.state;
      return <span class="badge">{String(never)}</span>;
    }
  }
}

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

export function Runs() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [open, setOpen] = useState(false);
  const [watched, setWatched] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    // Often while a run works or waits for its push, seldom otherwise, and never in a hidden tab (each read may ask
    // Claudestrator for its tasks).
    const load = async (): Promise<void> => {
      clearTimeout(t);
      if (stop) return;
      const r = document.visibilityState === 'visible' ? await call('runs', {}).catch(() => null) : null;
      if (stop) return;
      if (r) setRuns(r);
      const busy = (r ?? []).some((x) => x.state === 'running' || x.state === 'awaiting-push');
      t = setTimeout(() => void load(), busy ? 2000 : 15_000);
    };
    const shown = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    document.addEventListener('visibilitychange', shown);
    const off = runStarted.on((id) => {
      setOpen(true);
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

  if (!runs.length) return null;
  const active = runs.filter((r) => r.state === 'running').length;
  const toPush = runs.filter((r) => r.state === 'awaiting-push').length;

  const push = async (r: Run): Promise<void> => {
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
  };
  const dismiss = async (r: Run): Promise<void> => {
    if (r.state === 'awaiting-push' && !(await confirm({ title: 'Discard this change?', body: <p>The commit the agent made is not pushed; dismissing it deletes its worktree.</p>, ok: 'Discard', danger: true }))) return;
    await attempt(() => call('dismissRun', { id: r.id }));
    if (watched === r.id) setWatched(null);
  };
  const openTask = (r: Run): void => {
    if (embedded && r.taskId) window.parent.postMessage({ type: 'claudestrator:open-task', taskId: r.taskId }, '*');
  };

  return (
    <section class="runs" aria-label="Agent runs">
      <div class="runs-head" onClick={() => setOpen(!open)}>
        <Icon name="spark" />
        <b>Agents</b>
        <span class="muted small">
          {active ? `${active} running` : 'none running'}
          {toPush ? ` · ${toPush} to push` : ''} · {runs.length} in this session
        </span>
        <span class="grow" />
        <Icon name={open ? 'down' : 'chevron'} />
      </div>
      {open && (
        <div class="runs-list">
          {runs.map((r) => (
            <div key={r.id}>
              <div class="run">
                <StateBadge run={r} />
                <div class="what">
                  <div class="ellipsis">
                    <b>{KIND[r.kind]}</b>{' '}
                    {r.pr ? (
                      <>
                        <a onClick={() => openLink(r.pr!.url)}>{subject(r)}</a> <span class="muted">{r.pr.title}</span>
                      </>
                    ) : (
                      <span class="mono">{subject(r)}</span>
                    )}
                    {r.branch && <span class="muted"> onto {r.branch.onto}</span>}
                  </div>
                  <div class="small muted ellipsis" title={r.status}>
                    {r.engine === 'claudestrator' ? `Claudestrator ${r.taskId ?? ''} · ` : 'Claude Code · '}
                    {r.status} · {ago(r.startedAt)}
                  </div>
                </div>
                {r.engine === 'claudestrator' && embedded && r.taskId && (
                  <button class="btn sm" onClick={() => openTask(r)}>
                    Open task
                  </button>
                )}
                {r.engine === 'claude' && (
                  <button class="btn ghost sm" aria-pressed={watched === r.id} onClick={() => setWatched(watched === r.id ? null : r.id)}>
                    {watched === r.id ? 'Hide log' : 'Log'}
                  </button>
                )}
                {r.state === 'awaiting-push' && (
                  <button class={`btn sm ${r.force ? 'danger' : 'primary'}`} onClick={() => void push(r)}>
                    {r.force ? 'Force-push…' : 'Push…'}
                  </button>
                )}
                {r.state === 'running' ? (
                  <button class="btn ghost sm" onClick={() => void attempt(() => call('stopRun', { id: r.id }))}>
                    <Icon name="stop" size={13} />
                    Stop
                  </button>
                ) : (
                  <button class="btn ghost sm icon" title="Dismiss" aria-label="Dismiss" onClick={() => void dismiss(r)}>
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
              {watched === r.id && r.engine === 'claude' && <Log id={r.id} live={r.state === 'running'} state={r.state} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
