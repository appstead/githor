import './dom';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';

import type { FileChange, PrDraft } from '../../src/shared/api';
import { CommitDialog, CreatePrDialog, DescribeDialog } from '../../src/ui/authoring';
import { asks, toasts, type Ask, type Toast } from '../../src/ui/components';
import { pr, repo } from './fixtures';
import { fakeServer, Refusal, type Fake, type Handlers } from './server';
import { absent, painted, unmountAll } from './view';

let answers: boolean[];
let questions: Ask[];
let toasted: Toast[];
let opened: string[];
let off: (() => void)[];
beforeEach(() => {
  answers = [];
  questions = [];
  toasted = [];
  opened = [];
  window.open = ((url: string) => (opened.push(url), null)) as typeof window.open;
  off = [
    asks.on((a) => {
      questions.push(a);
      a.resolve(answers.shift() ?? false);
    }),
    toasts.on((t) => toasted.push(t)),
  ];
});
afterEach(async () => {
  await unmountAll();
  off.forEach((f) => f());
});

const file = (path: string, over: Partial<FileChange> = {}): FileChange => ({ path, kind: 'modified', staged: false, unstaged: true, adds: 1, dels: 0, ...over });
const box = (name: string): HTMLInputElement => screen.getByText(name, { selector: '.mono' }).closest('label')!.querySelector('input')!;

async function commitDialog(files: FileChange[], more: Handlers = {}, r = repo({ branch: 'feat/x', upstream: 'origin/feat/x' })): Promise<{ server: Fake; closed: string[] }> {
  const closed: string[] = [];
  const server = fakeServer({
    changes: () => files,
    suggestCommit: () => ({ subject: 'feat: add a', body: 'Because b.' }),
    commit: (p) => ({ repo: p.repo, ok: true, message: p.push ? 'committed and pushed' : 'committed' }),
    ...more,
  });
  render(<CommitDialog repo={r} onClose={() => closed.push('close')} onDone={() => closed.push('done')} />);
  if (files.length) await screen.findByText(`${files.length} changed`);
  await painted();
  return { server, closed };
}

test('commit: every file is picked but a conflicted one, which blocks the commit until it is resolved', async () => {
  await commitDialog([file('a.ts'), file('b.ts', { kind: 'untracked', adds: null, dels: null }), file('c.ts', { kind: 'conflicted' })]);

  assert.equal(box('a.ts').checked, true);
  assert.equal(box('b.ts').checked, true);
  assert.equal(box('c.ts').checked, false);
  assert.equal(box('c.ts').disabled, true);
  assert.ok(screen.getByText(/unresolved conflicts/));
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'fix: x' } });
  assert.equal((screen.getByRole('button', { name: /^Commit 2 files/ }) as HTMLButtonElement).disabled, true);
});

test('commit: the totals follow the files picked, and the box at the top picks all or none', async () => {
  await commitDialog([file('a.ts', { adds: 3, dels: 1 }), file('b.ts', { adds: 2, dels: 5 })]);
  const all = within(screen.getByText('2 changed').closest('label')!).getByRole('checkbox') as HTMLInputElement;

  const totals = (): string => [...document.querySelectorAll('.files-head .mono')].map((e) => e.textContent).join(' ');
  assert.equal(totals(), '+5 −6');
  fireEvent.click(box('a.ts'));
  assert.equal(totals(), '+2 −5');
  assert.equal(all.checked, false);
  fireEvent.click(all);
  assert.equal(box('a.ts').checked, true);
  fireEvent.click(all);
  assert.equal(box('b.ts').checked, false);
  assert.ok(screen.getByRole('button', { name: /^Commit\s*$/ }));
});

test('commit: Write with AI asks for the picked files with the writer model, and fills the message', async () => {
  const { server } = await commitDialog([file('a.ts'), file('b.ts')]);
  fireEvent.click(box('b.ts'));

  fireEvent.click(screen.getByRole('button', { name: /Write with AI/ }));

  await waitFor(() => assert.equal((screen.getByPlaceholderText(/Subject/) as HTMLInputElement).value, 'feat: add a'));
  assert.equal((screen.getByPlaceholderText(/Body/) as HTMLTextAreaElement).value, 'Because b.');
  assert.deepEqual(server.of('suggestCommit'), [{ repo: 'api', paths: ['a.ts'], options: { model: 'sonnet', effort: 'low' } }]);
});

test('commit: a commit sends subject and body as one message, unconfirmed and not pushed', async () => {
  const { server, closed } = await commitDialog([file('a.ts')]);
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: '  fix: one  ' } });
  fireEvent.input(screen.getByPlaceholderText(/Body/), { target: { value: 'why\n' } });

  fireEvent.click(screen.getByRole('button', { name: /^Commit 1 file$/ }));

  await waitFor(() => assert.deepEqual(server.of('commit'), [{ repo: 'api', paths: ['a.ts'], message: 'fix: one\n\nwhy', push: false, confirmed: false }]));
  await waitFor(() => assert.deepEqual(closed, ['done']));
  assert.deepEqual(toasted.map((t) => [t.kind, t.text]), [['ok', 'api: committed']]);
});

test('commit: a push asks first, says where it goes, and is sent confirmed', async () => {
  const { server, closed } = await commitDialog([file('a.ts')]);
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'fix: one' } });

  answers.push(false);
  fireEvent.click(screen.getByRole('button', { name: 'Commit and push…' }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('commit'), []);
  assert.equal(questions[0]?.title, 'Commit and push feat/x?');

  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: 'Commit and push…' }));
  await waitFor(() => assert.deepEqual(server.of('commit'), [{ repo: 'api', paths: ['a.ts'], message: 'fix: one', push: true, confirmed: true }]));
  await waitFor(() => assert.deepEqual(closed, ['done']));
});

test('commit: committed but not pushed still counts as done; a commit refused does not', async () => {
  const outcome = { ok: false, message: 'committed; the push failed: rejected' };
  const { closed } = await commitDialog([file('a.ts')], { commit: (p) => ({ repo: p.repo, ...outcome }) });
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'fix: one' } });
  fireEvent.click(screen.getByRole('button', { name: /^Commit 1 file$/ }));
  await waitFor(() => assert.deepEqual(closed, ['done']));
  assert.equal(toasted[0]?.kind, 'bad');

  Object.assign(outcome, { message: 'nothing to commit' });
  fireEvent.click(screen.getByRole('button', { name: /^Commit 1 file$/ }));
  await waitFor(() => assert.equal(toasted.length, 2));
  assert.deepEqual(closed, ['done'], 'the dialog stays');
});

test('commit: on no branch nothing can be pushed; a long subject is warned about', async () => {
  await commitDialog([file('a.ts')], {}, repo({ branch: null, head: 'abc1234' }));

  assert.equal((screen.getByRole('button', { name: 'Commit and push…' }) as HTMLButtonElement).disabled, true);
  assert.ok(screen.getByText('detached at abc1234'));
  fireEvent.input(screen.getByPlaceholderText(/Subject/), { target: { value: 'x'.repeat(73) } });
  assert.ok(screen.getByText(/The subject is 73 characters/));
});

test('commit: the changes cannot be read, the dialog closes', async () => {
  const { closed } = await commitDialog([], { changes: () => Promise.reject(new Refusal('git_failed', 'not a repository')) });

  await waitFor(() => assert.deepEqual(closed, ['close']));
  assert.deepEqual(toasted.map((t) => t.text), ['not a repository']);
});

const draft = (over: Partial<PrDraft> = {}): PrDraft => ({ repo: 'api', branch: 'feat/x', base: 'main', title: 'Feat x', body: 'Body', commits: 2, existing: null, pushed: false, template: false, ...over });

async function prDialog(first: PrDraft, more: Handlers = {}): Promise<{ server: Fake; closed: number[] }> {
  const closed: number[] = [];
  const server = fakeServer({ prDraft: (p) => (p.write ? draft({ ...first, title: 'Written', body: 'Written body' }) : first), createPr: () => ({ url: 'https://github.com/acme/api/pull/9' }), ...more });
  render(<CreatePrDialog repo={repo()} branch="feat/x" onClose={() => closed.push(1)} />);
  await screen.findByRole('dialog', { name: 'Pull request from feat/x' });
  await waitFor(() => absent(screen.queryByText(/Fetching feat\/x/)));
  return { server, closed };
}

test('pull request: the branch has one already: a link to it, and nothing to create', async () => {
  const { server } = await prDialog(draft({ existing: 'https://github.com/acme/api/pull/3' }));

  fireEvent.click(screen.getByRole('button', { name: /Open it/ }));

  assert.deepEqual(opened, ['https://github.com/acme/api/pull/3']);
  absent(screen.queryByRole('button', { name: /Push and open/ }));
  assert.deepEqual(server.of('prDraft').map((p) => p.write), [false]);
});

test('pull request: no commit of its own, nothing to open', async () => {
  await prDialog(draft({ commits: 0 }));

  assert.ok(screen.getByText(/Nothing to open a pull request for/));
  assert.equal((screen.getByRole('button', { name: /Push and open/ }) as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole('button', { name: /Write with AI/ }) as HTMLButtonElement).disabled, true);
});

test('pull request: written by Claude Code on its base, edited, opened after a confirmation as a draft or not', async () => {
  const { server, closed } = await prDialog(draft({ base: 'develop', template: true }));
  assert.ok(screen.getByText(/The repository has a template/));

  fireEvent.click(screen.getByRole('button', { name: /Write with AI/ }));
  await waitFor(() => assert.equal((screen.getByPlaceholderText('Title') as HTMLInputElement).value, 'Written'));
  assert.equal(server.of('prDraft')[1]?.base, 'develop', 'written against the base it was drafted on');
  fireEvent.input(screen.getByPlaceholderText('Title'), { target: { value: 'Mine' } });
  fireEvent.click(screen.getByLabelText('Open as a draft'));

  answers.push(false);
  fireEvent.click(screen.getByRole('button', { name: /Push and open/ }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('createPr'), []);

  answers.push(true);
  fireEvent.click(screen.getByRole('button', { name: /Push and open/ }));
  await waitFor(() => assert.deepEqual(server.of('createPr'), [{ repo: 'api', branch: 'feat/x', base: 'develop', title: 'Mine', body: 'Written body', draft: false, confirmed: true }]));
  await waitFor(() => assert.deepEqual(closed, [1]));
  assert.deepEqual(opened, ['https://github.com/acme/api/pull/9']);
});

test('pull request: already pushed, the button says it only opens it', async () => {
  await prDialog(draft({ pushed: true }));

  assert.ok(screen.getByRole('button', { name: /Open pull request…/ }));
  assert.ok(screen.getByText(/on origin as here/));
});

test('pull request: the draft cannot be read, the dialog closes', async () => {
  const closed: number[] = [];
  fakeServer({ prDraft: () => Promise.reject(new Refusal('no_branch', 'no such branch')) });
  render(<CreatePrDialog repo={repo()} branch="feat/x" onClose={() => closed.push(1)} />);

  await waitFor(() => assert.deepEqual(closed, [1]));
});

async function describe(more: Handlers = {}): Promise<{ server: Fake; closed: number[] }> {
  const closed: number[] = [];
  const server = fakeServer({ describePr: () => ({ url: 'u', title: 'New title', body: 'New body', current: { title: 'Old title', body: '' } }), updatePr: () => ({ message: 'updated #7' }), ...more });
  render(<DescribeDialog pr={pr()} onClose={() => closed.push(1)} />);
  return { server, closed };
}

test('description: written at once from the diff; the old one is a click away; replaced only after a confirmation', async () => {
  const { server, closed } = await describe();
  await screen.findByDisplayValue('New title');
  assert.equal(server.of('describePr')[0]?.options.effort, 'low');

  fireEvent.click(screen.getByRole('button', { name: /What it says now/ }));
  assert.match(document.querySelector('.dialog pre')?.textContent ?? '', /Old title\s+\(no description\)/);

  answers.push(false);
  fireEvent.click(screen.getByRole('button', { name: /Update on GitHub/ }));
  await waitFor(() => assert.equal(questions.length, 1));
  assert.deepEqual(server.of('updatePr'), []);

  answers.push(true);
  fireEvent.input(screen.getByDisplayValue('New body'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByRole('button', { name: /Update on GitHub/ }));
  await waitFor(() => assert.equal(server.of('updatePr').length, 1));
  const sent = server.of('updatePr')[0]!;
  assert.deepEqual([sent.title, sent.body, sent.confirmed, sent.pr.number], ['New title', 'Edited', true, 7]);
  await waitFor(() => assert.deepEqual(closed, [1]));
});

test('description: Claude Code cannot write it, the dialog closes; a second try that fails keeps the first text', async () => {
  const first = await describe({ describePr: () => Promise.reject(new Refusal('claude_failed', 'no claude')) });
  await waitFor(() => assert.deepEqual(first.closed, [1]));
  await unmountAll();

  let calls = 0;
  const second = await describe({ describePr: () => (++calls === 1 ? { url: 'u', title: 'T', body: 'B', current: { title: 'o', body: 'b' } } : Promise.reject(new Refusal('claude_failed', 'busy'))) });
  await screen.findByDisplayValue('T');
  fireEvent.click(screen.getByRole('button', { name: /Write again/ }));
  await waitFor(() => assert.equal(calls, 2));
  await waitFor(() => assert.ok(toasted.some((t) => t.text === 'busy')));
  assert.ok(screen.getByDisplayValue('T'));
  assert.deepEqual(second.closed, []);
});

test('writer picker: the model and effort Claude Code writes with are kept for every dialog', async () => {
  const { server } = await commitDialog([file('a.ts')]);

  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'opus' } });
  await waitFor(() => assert.equal((screen.getByLabelText('Model') as HTMLSelectElement).value, 'opus'));
  fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'medium' } });
  fireEvent.click(screen.getByRole('button', { name: /Write with AI/ }));

  await waitFor(() => assert.deepEqual(server.of('suggestCommit')[0]?.options, { model: 'opus', effort: 'medium' }));
  await waitFor(() => assert.deepEqual(server.of('setPrefs').at(-1)?.prefs.writer, { model: 'opus', effort: 'medium' }, 'kept by the server'));
});
