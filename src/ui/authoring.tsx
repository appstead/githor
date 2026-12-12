// The texts around git that Claude Code drafts and you finish: a commit of the files you pick, a pull request from a
// branch, a pull request's description. Nothing is written by itself: *Write with AI* fills the fields, you edit them,
// and only your button commits, pushes or publishes.
import { useEffect, useMemo, useState } from 'preact/hooks';

import { EFFORTS, MODELS } from '../shared/agents';
import type { FileChange, PrDraft, PullRequest, Repo } from '../shared/api';
import { call, openLink } from './api';
import { attempt, confirm, Dialog, Icon, toast } from './components';
import { usePrefs } from './prefs';

/** The model that writes, next to the button that asks it. */
function WriterPicker() {
  const [prefs, setPrefs] = usePrefs();
  return (
    <span class="row writer-picker" title="The model and effort Claude Code writes with: one answer, so a quick one does">
      <select class="input sm" aria-label="Model" value={prefs.writer.model} onChange={(e) => setPrefs({ ...prefs, writer: { ...prefs.writer, model: e.currentTarget.value } })}>
        {MODELS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <select class="input sm" aria-label="Effort" value={prefs.writer.effort} onChange={(e) => setPrefs({ ...prefs, writer: { ...prefs.writer, effort: e.currentTarget.value as (typeof EFFORTS)[number] } })}>
        {EFFORTS.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </span>
  );
}

function WriteButton({ busy, disabled, onClick, label = 'Write with AI' }: { busy: boolean; disabled?: boolean; onClick: () => void; label?: string }) {
  return (
    <button class="btn sm" disabled={busy || disabled} onClick={onClick}>
      {busy ? <span class="spinner" /> : <Icon name="spark" size={14} />}
      {busy ? 'Writing…' : label}
    </button>
  );
}

const KIND_LABEL: Record<FileChange['kind'], string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', typechange: 'T', untracked: 'U', conflicted: '!' };

function FileRow({ f, on, toggle }: { f: FileChange; on: boolean; toggle: () => void }) {
  const conflicted = f.kind === 'conflicted';
  return (
    <li class={`file ${conflicted ? 'conflicted' : ''}`}>
      <label class="row">
        <input type="checkbox" checked={on} disabled={conflicted} onChange={toggle} />
        <span class={`kind k-${f.kind}`} title={f.kind}>
          {KIND_LABEL[f.kind]}
        </span>
        <span class="mono ellipsis" title={f.from ? `${f.from} → ${f.path}` : f.path}>
          {f.from && <span class="faint">{f.from} → </span>}
          {f.path}
        </span>
        <span class="grow" />
        {f.adds !== null && <span class="mono small adds">+{f.adds}</span>}
        {f.dels !== null && <span class="mono small dels">−{f.dels}</span>}
        {f.staged && !f.unstaged && <span class="badge plain info">staged</span>}
      </label>
    </li>
  );
}

/** Commit the files you pick in a checkout, with a message Claude Code drafts from their diff. */
export function CommitDialog({ repo, onClose, onDone }: { repo: Repo; onClose: () => void; onDone: () => void }) {
  const [prefs] = usePrefs();
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void attempt(() => call('changes', { repo: repo.name })).then((list) => {
      if (!list) return onClose();
      setFiles(list);
      setPicked(new Set(list.filter((f) => f.kind !== 'conflicted').map((f) => f.path)));
    });
  }, [repo.name]);

  const pickable = (files ?? []).filter((f) => f.kind !== 'conflicted');
  const all = pickable.length > 0 && pickable.every((f) => picked.has(f.path));
  const toggle = (p: string): void => {
    const next = new Set(picked);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setPicked(next);
  };
  const totals = useMemo(() => {
    const shown = (files ?? []).filter((f) => picked.has(f.path));
    return { adds: shown.reduce((n, f) => n + (f.adds ?? 0), 0), dels: shown.reduce((n, f) => n + (f.dels ?? 0), 0) };
  }, [files, picked]);

  const write = async (): Promise<void> => {
    setWriting(true);
    const m = await attempt(() => call('suggestCommit', { repo: repo.name, paths: [...picked], options: prefs.writer }));
    setWriting(false);
    if (!m) return;
    setSubject(m.subject);
    setBody(m.body);
  };
  const commit = async (push: boolean): Promise<void> => {
    if (push && !(await confirm({ title: `Commit and push ${repo.branch ?? ''}?`, body: <p>{repo.upstream && !repo.gone ? `Pushes ${repo.branch} to ${repo.upstream}.` : `Pushes ${repo.branch} to origin and tracks it there.`} Never forced.</p>, ok: 'Commit and push' }))) return;
    setBusy(true);
    const message = body.trim() ? `${subject.trim()}\n\n${body.trim()}` : subject.trim();
    const r = await attempt(() => call('commit', { repo: repo.name, paths: [...picked], message, push, confirmed: push }));
    setBusy(false);
    if (!r) return;
    toast(r.ok ? 'ok' : 'bad', `${repo.name}: ${r.message}`);
    if (r.ok || /committed/.test(r.message)) onDone();
  };
  const ready = picked.size > 0 && subject.trim().length > 0 && !busy;
  const conflicted = (files ?? []).some((f) => f.kind === 'conflicted');

  return (
    <Dialog
      title={`Commit in ${repo.name}`}
      wide
      onClose={onClose}
      actions={
        <>
          <span class="muted small grow">{repo.branch ? `on ${repo.branch}` : `detached at ${repo.head}`}</span>
          <button class="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button class="btn" disabled={!ready || !repo.branch || conflicted} onClick={() => void commit(true)} title={repo.branch ? undefined : 'On no branch: nothing to push to'}>
            Commit and push…
          </button>
          <button class="btn primary" disabled={!ready || conflicted} onClick={() => void commit(false)}>
            {busy && <span class="spinner" />}Commit {picked.size ? `${picked.size} file${picked.size === 1 ? '' : 's'}` : ''}
          </button>
        </>
      }
    >
      {!files ? (
        <p class="row">
          <span class="spinner" />
          Reading the changes…
        </p>
      ) : (
        <>
          {conflicted && <div class="banner bad">This checkout has unresolved conflicts: resolve them (and stage the result) before committing.</div>}
          <div class="row files-head">
            <label class="row">
              <input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(pickable.map((f) => f.path)))} />
              <b>{files.length} changed</b>
            </label>
            <span class="grow" />
            <span class="mono small adds">+{totals.adds}</span>
            <span class="mono small dels">−{totals.dels}</span>
          </div>
          <ul class="pick-list files">
            {files.map((f) => (
              <FileRow key={f.path} f={f} on={picked.has(f.path)} toggle={() => toggle(f.path)} />
            ))}
          </ul>
          <div class="row compose-head">
            <b>Message</b>
            <span class="grow" />
            <WriterPicker />
            <WriteButton busy={writing} disabled={!picked.size} onClick={() => void write()} />
          </div>
          <input class="input mono" placeholder="Subject: what the change does" value={subject} maxLength={200} onInput={(e) => setSubject(e.currentTarget.value)} />
          <textarea class="input mono" rows={5} placeholder="Body (optional): why" value={body} onInput={(e) => setBody(e.currentTarget.value)} />
          {subject.length > 72 && <p class="small warn-text">The subject is {subject.length} characters: most tools cut it at 72.</p>}
        </>
      )}
    </Dialog>
  );
}

/** A pull request from a branch: what it would hold, its text written by Claude Code, and the push that opens it. */
export function CreatePrDialog({ repo, branch, onClose }: { repo: Repo; branch: string; onClose: () => void }) {
  const [prefs] = usePrefs();
  const [draft, setDraft] = useState<PrDraft | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [asDraft, setAsDraft] = useState(true);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);

  const fill = (d: PrDraft): void => {
    setDraft(d);
    setTitle(d.title);
    setBody(d.body);
  };
  useEffect(() => {
    void attempt(() => call('prDraft', { repo: repo.name, branch, base: null, write: false, options: prefs.writer })).then((d) => (d ? fill(d) : onClose()));
  }, [repo.name, branch]);

  const write = async (): Promise<void> => {
    if (!draft) return;
    setWriting(true);
    const d = await attempt(() => call('prDraft', { repo: repo.name, branch, base: draft.base, write: true, options: prefs.writer }));
    setWriting(false);
    if (d) fill(d);
  };
  const create = async (): Promise<void> => {
    if (!draft) return;
    const yes = await confirm({ title: `Open a pull request of ${branch}?`, body: <p>{draft.pushed ? `${branch} is on origin as it is here.` : `Pushes ${branch} to origin (never forced), then`} opens {asDraft ? 'a draft pull request' : 'a pull request'} into {draft.base} on GitHub.</p>, ok: 'Open it' });
    if (!yes) return;
    setBusy(true);
    const r = await attempt(() => call('createPr', { repo: repo.name, branch, base: draft.base, title, body, draft: asDraft, confirmed: true }));
    setBusy(false);
    if (!r) return;
    toast('ok', `Opened ${r.url}`);
    openLink(r.url);
    onClose();
  };

  return (
    <Dialog
      title={`Pull request from ${branch}`}
      wide
      onClose={onClose}
      actions={
        <>
          {draft && !draft.existing && (
            <label class="row small grow">
              <input type="checkbox" checked={asDraft} onChange={() => setAsDraft(!asDraft)} />
              Open as a draft
            </label>
          )}
          <button class="btn ghost" onClick={onClose}>
            Cancel
          </button>
          {draft?.existing ? (
            <button class="btn primary" onClick={() => openLink(draft.existing!)}>
              <Icon name="external" size={14} />
              Open it
            </button>
          ) : (
            <button class="btn primary" disabled={!draft || !draft.commits || !title.trim() || busy} onClick={() => void create()}>
              {busy && <span class="spinner" />}
              {draft && !draft.pushed ? 'Push and open…' : 'Open pull request…'}
            </button>
          )}
        </>
      }
    >
      {!draft ? (
        <p class="row">
          <span class="spinner" />
          Fetching {branch} and its base…
        </p>
      ) : draft.existing ? (
        <p>
          {branch} has an open pull request already: <a onClick={() => openLink(draft.existing!)}>{draft.existing}</a>
        </p>
      ) : (
        <>
          <p class="small">
            <b>{draft.commits}</b> commit{draft.commits === 1 ? '' : 's'} of <span class="mono">{branch}</span> not in <span class="mono">{draft.base}</span>
            {draft.pushed ? ', on origin as here.' : ', to push.'}
            {draft.template && ' The repository has a template: the description follows it.'}
          </p>
          {!draft.commits && <div class="banner">Nothing to open a pull request for: {branch} has no commit that is not in {draft.base}.</div>}
          <div class="row compose-head">
            <b>Title and description</b>
            <span class="grow" />
            <WriterPicker />
            <WriteButton busy={writing} disabled={!draft.commits} onClick={() => void write()} />
          </div>
          <input class="input" placeholder="Title" value={title} maxLength={250} onInput={(e) => setTitle(e.currentTarget.value)} />
          <textarea class="input mono" rows={12} placeholder="Description (Markdown)" value={body} onInput={(e) => setBody(e.currentTarget.value)} />
        </>
      )}
    </Dialog>
  );
}

/** A pull request's title and description written anew from its diff, edited here, then sent to GitHub. */
export function DescribeDialog({ pr, onClose }: { pr: PullRequest; onClose: () => void }) {
  const [prefs] = usePrefs();
  const [current, setCurrent] = useState<{ title: string; body: string } | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showOld, setShowOld] = useState(false);

  const write = async (): Promise<void> => {
    setWriting(true);
    const d = await attempt(() => call('describePr', { pr, options: prefs.writer }));
    setWriting(false);
    if (!d) {
      if (!current) onClose();
      return;
    }
    setCurrent(d.current);
    setTitle(d.title);
    setBody(d.body);
  };
  useEffect(() => void write(), [pr.owner, pr.repo, pr.number]);

  const update = async (): Promise<void> => {
    if (!(await confirm({ title: `Replace the description of #${pr.number}?`, body: <p>Its title and description on GitHub become what you see here. GitHub keeps the old one in the edit history.</p>, ok: 'Replace' }))) return;
    setBusy(true);
    const r = await attempt(() => call('updatePr', { pr, title, body, confirmed: true }));
    setBusy(false);
    if (!r) return;
    toast('ok', r.message);
    onClose();
  };

  return (
    <Dialog
      title={`Description of ${pr.repo}#${pr.number}`}
      wide
      onClose={onClose}
      actions={
        <>
          <span class="grow" />
          <button class="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button class="btn primary" disabled={!current || writing || busy || !title.trim()} onClick={() => void update()}>
            {busy && <span class="spinner" />}Update on GitHub…
          </button>
        </>
      }
    >
      <div class="row compose-head">
        <span class="muted small ellipsis">{pr.title}</span>
        <span class="grow" />
        <WriterPicker />
        <WriteButton busy={writing} onClick={() => void write()} label="Write again" />
      </div>
      {!current ? (
        <p class="row">
          <span class="spinner" />
          Claude Code reads the diff and writes…
        </p>
      ) : (
        <>
          <input class="input" value={title} maxLength={250} onInput={(e) => setTitle(e.currentTarget.value)} />
          <textarea class="input mono" rows={14} value={body} onInput={(e) => setBody(e.currentTarget.value)} />
          <button class="btn ghost sm" aria-expanded={showOld} onClick={() => setShowOld(!showOld)}>
            <Icon name={showOld ? 'down' : 'chevron'} size={13} />
            What it says now
          </button>
          {showOld && (
            <pre>
              {current.title}
              {'\n\n'}
              {current.body || '(no description)'}
            </pre>
          )}
        </>
      )}
    </Dialog>
  );
}
