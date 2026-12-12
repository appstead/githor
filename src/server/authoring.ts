// What a person writes around git, written with Claude Code and applied once they agree: a commit of the files they
// pick with its message, a pull request from a branch with its title and description, a pull request's description
// written anew. The text is only suggested; the page shows it to edit, and nothing is committed, pushed or published
// until the page asks for it (a push and a publication with `confirmed: true`).
import fs from 'node:fs';
import path from 'node:path';

import type { AgentOptions, CommitMessage, FileChange, FileKind, PrDescription, PrDraft, PrRef, Repo, RepoOutcome } from '../shared/api.js';
import type { Checkouts } from './checkouts.js';
import { ApiError } from './errors.js';
import { why } from './exec.js';
import { checkRef, type GitHub } from './github.js';
import { COMMIT_SYSTEM, commitPrompt, PR_SYSTEM, prPrompt } from './prompts.js';
import { clip, COMMIT_SCHEMA, DIFF_KEEP, parseCommitMessage, parsePrText, PR_SCHEMA, type Writer } from './writer.js';

const NETWORK_MS = 120_000;
/** A commit may run hooks (lint, tests): they get time. */
const COMMIT_MS = 5 * 60_000;
/** git reads every path as written, never as a pathspec's magic (`:(exclude)…`). */
const LITERAL = '--literal-pathspecs';
const TEMPLATES = ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md'];
/** An untracked file shown to the writer: its start. */
const NEW_FILE_KEEP = 4000;

const KIND: Record<string, FileKind> = { M: 'modified', A: 'added', C: 'added', D: 'deleted', R: 'renamed', T: 'typechange' };

/** `git status --porcelain=v2 -z --untracked-files=all` and `git diff HEAD -M --numstat -z`, as changed files. */
export function parseFileChanges(status: string, numstat: string): FileChange[] {
  const stats = new Map<string, [number | null, number | null]>();
  const n = numstat.split('\0');
  for (let i = 0; i < n.length; i++) {
    const [a = '', d = '', p = ''] = (n[i] ?? '').split('\t');
    if (a === '' && d === '') continue;
    const num = (x: string): number | null => (x === '-' ? null : Number(x));
    // A rename: its paths follow, the old then the new.
    const file = p === '' ? (i += 2, n[i] ?? '') : p;
    stats.set(file, [num(a), num(d)]);
  }
  const out: FileChange[] = [];
  const parts = status.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i] ?? '';
    if (line.startsWith('? ')) {
      out.push({ path: line.slice(2), kind: 'untracked', staged: false, unstaged: true, adds: null, dels: null });
      continue;
    }
    const type = line[0];
    if (type !== '1' && type !== '2' && type !== 'u') continue;
    const xy = line.slice(2, 4);
    // Fields before the path: 1 → 8, 2 → 9, u → 10.
    const fields = line.split(' ');
    const file = fields.slice(type === '1' ? 8 : type === '2' ? 9 : 10).join(' ');
    const from = type === '2' ? (parts[++i] ?? '') : undefined;
    const kind: FileKind = type === 'u' ? 'conflicted' : (KIND[xy[0] !== '.' ? xy[0]! : xy[1]!] ?? 'modified');
    const [adds, dels] = stats.get(file) ?? [null, null];
    out.push({ path: file, ...(from && { from }), kind, staged: xy[0] !== '.', unstaged: xy[1] !== '.', adds, dels });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export interface AuthoringDeps {
  checkouts: Pick<Checkouts, 'repo' | 'git' | 'write' | 'path' | 'root'>;
  github: Pick<GitHub, 'forWriting' | 'editText' | 'openPrOf' | 'create'>;
  writer: Pick<Writer, 'write'>;
}

export class Authoring {
  readonly #d: AuthoringDeps;

  constructor(deps: AuthoringDeps) {
    this.#d = deps;
  }

  async #run(repo: string, args: readonly string[], opts: { timeoutMs?: number; input?: string } = {}): Promise<string> {
    const r = await this.#d.checkouts.git(repo, args, opts);
    if (r.code !== 0) throw new ApiError('git_failed', `git ${args.find((a) => !a.startsWith('-')) ?? ''}: ${why(r)}`);
    return r.stdout;
  }

  async changes(repo: string): Promise<FileChange[]> {
    await this.#d.checkouts.repo(repo);
    const [status, numstat] = await Promise.all([
      this.#d.checkouts.git(repo, ['status', '--porcelain=v2', '-z', '--untracked-files=all']),
      // A repository with no commit yet has no HEAD to compare with: its files show without counts.
      this.#d.checkouts.git(repo, ['diff', 'HEAD', '-M', '--numstat', '-z']),
    ]);
    if (status.code !== 0) throw new ApiError('git_failed', why(status));
    return parseFileChanges(status.stdout, numstat.code === 0 ? numstat.stdout : '');
  }

  /** The files the page picked, as changes git has now: a path it does not list is refused. */
  async #picked(repo: string, paths: readonly string[]): Promise<FileChange[]> {
    if (!paths.length) throw new ApiError('no_files', 'pick at least one file');
    const all = await this.changes(repo);
    const byPath = new Map(all.map((f) => [f.path, f]));
    const picked = paths.map((p) => byPath.get(p));
    const missing = paths.filter((_, i) => !picked[i]);
    if (missing.length) throw new ApiError('unknown_path', `not a changed file of ${repo} now: ${missing.slice(0, 3).join(', ')}`);
    return picked as FileChange[];
  }

  /** What committing these files would record: their diff against HEAD, and the start of each new file. */
  async #diff(repo: string, files: readonly FileChange[]): Promise<string> {
    const tracked = files.filter((f) => f.kind !== 'untracked').flatMap((f) => (f.from ? [f.from, f.path] : [f.path]));
    const head = (await this.#d.checkouts.git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
    const parts: string[] = [];
    if (tracked.length) parts.push(await this.#run(repo, [LITERAL, 'diff', ...(head ? ['HEAD'] : ['--cached']), '-M', '--', ...tracked]));
    const dir = this.#d.checkouts.path(repo);
    for (const f of files.filter((x) => x.kind === 'untracked').slice(0, 30)) {
      const text = await fs.promises.readFile(path.join(dir, f.path), 'utf8').catch(() => null);
      parts.push(text === null ? `new file ${f.path} (unreadable)` : text.includes('\0') ? `new binary file ${f.path}` : `new file ${f.path}:\n${clip(text, NEW_FILE_KEEP)}`);
    }
    return clip(parts.join('\n'), DIFF_KEEP);
  }

  async suggestCommit({ repo, paths, options }: { repo: string; paths: readonly string[]; options: AgentOptions }): Promise<CommitMessage> {
    const r = await this.#d.checkouts.repo(repo);
    const files = await this.#picked(repo, paths);
    const [diff, log] = await Promise.all([this.#diff(repo, files), this.#d.checkouts.git(repo, ['log', '-n', '15', '--format=%s'])]);
    const recent = log.code === 0 ? log.stdout.split('\n').filter(Boolean) : [];
    const answer = await this.#d.writer.write({ cwd: this.#d.checkouts.path(repo), system: COMMIT_SYSTEM, prompt: commitPrompt({ branch: r.branch, recent, diff }), schema: COMMIT_SCHEMA, options });
    return parseCommitMessage(answer);
  }

  /** Commits the picked files as they are in the working tree (other staged files stay staged), and pushes on request. */
  async commit({ repo, paths, message, push, confirmed }: { repo: string; paths: readonly string[]; message: string; push: boolean; confirmed: boolean }): Promise<RepoOutcome> {
    if (push && !confirmed) throw new ApiError('needs_confirmation', 'pushing needs your confirmation');
    const text = message.trim();
    if (!text) throw new ApiError('no_message', 'write a commit message');
    const r = await this.#d.checkouts.repo(repo);
    if (r.changes.conflicted) throw new ApiError('conflicts', `${repo} has unresolved conflicts: resolve them first`);
    if (push && !r.branch) throw new ApiError('detached', `${repo} is on no branch: there is nothing to push to`);
    const files = await this.#picked(repo, paths);
    const specs = files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path]));
    return this.#d.checkouts.write(repo, async () => {
      await this.#run(repo, [LITERAL, 'add', '-A', '--', ...specs]);
      const c = await this.#d.checkouts.git(repo, [LITERAL, 'commit', '--quiet', '--cleanup=strip', '-F', '-', '--', ...specs], { input: `${text}\n`, timeoutMs: COMMIT_MS });
      if (c.code !== 0) return { repo, ok: false, message: `not committed: ${why(c)}` };
      const subject = text.split('\n')[0] ?? '';
      if (!push) return { repo, ok: true, message: `committed: ${subject}` };
      const args = r.upstream && !r.gone ? ['push', '--quiet'] : ['push', '--quiet', '-u', 'origin', `refs/heads/${r.branch!}:refs/heads/${r.branch!}`];
      const p = await this.#d.checkouts.git(repo, args, { timeoutMs: NETWORK_MS });
      return p.code === 0 ? { repo, ok: true, message: `committed and pushed: ${subject}` } : { repo, ok: false, message: `committed, but the push was refused: ${why(p)}` };
    });
  }

  #github(r: Repo): { owner: string; name: string } {
    if (!r.remote || r.remote.host !== 'github.com') throw new ApiError('no_github', `${r.name}'s origin is not on github.com`);
    return { owner: r.remote.owner, name: r.remote.name };
  }

  async #template(repo: string): Promise<string | null> {
    const dir = this.#d.checkouts.path(repo);
    for (const t of TEMPLATES) {
      const text = await fs.promises.readFile(path.join(dir, t), 'utf8').catch(() => null);
      if (text !== null && text.trim()) return clip(text, 8000);
    }
    return null;
  }

  async #sha(repo: string, ref: string): Promise<string | null> {
    const r = await this.#d.checkouts.git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** What a pull request of `branch` into `base` holds, read after a fetch; written by Claude Code when `write`. */
  async prDraft({ repo, branch, base, write, options }: { repo: string; branch: string; base: string | null; write: boolean; options: AgentOptions }): Promise<PrDraft> {
    const r = await this.#d.checkouts.repo(repo);
    const gh = this.#github(r);
    const into = base ?? r.defaultBranch;
    if (!into) throw new ApiError('no_base', `${repo} has no default branch: name the base`);
    if (into === branch) throw new ApiError('same_branch', `${branch} is the base itself`);
    const tip = await this.#sha(repo, `refs/heads/${branch}`);
    if (!tip) throw new ApiError('no_branch', `${repo} has no branch ${branch}`);
    // Each fetched alone, in the repository's turn to be written: a branch not on origin yet fails its own fetch only.
    await this.#d.checkouts.write(repo, async () => {
      for (const b of [into, branch]) await this.#d.checkouts.git(repo, ['fetch', '--quiet', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`], { timeoutMs: NETWORK_MS });
    });
    const baseRef = (await this.#sha(repo, `refs/remotes/origin/${into}`)) ? `refs/remotes/origin/${into}` : `refs/heads/${into}`;
    if (!(await this.#sha(repo, baseRef))) throw new ApiError('no_base', `${repo} has no branch ${into}, here or on origin`);
    const range = `${baseRef}..refs/heads/${branch}`;
    const [count, log, existing, template, remoteTip] = await Promise.all([
      this.#run(repo, ['rev-list', '--count', range]),
      this.#run(repo, ['log', '--reverse', '--format=- %s%n%w(0,2,2)%b', range]),
      this.#d.github.openPrOf({ ...gh, head: branch }),
      this.#template(repo),
      this.#sha(repo, `refs/remotes/origin/${branch}`),
    ]);
    const commits = Number(count.trim()) || 0;
    const subjects = log.split('\n').filter((l) => l.startsWith('- '));
    let text = { title: subjects.length === 1 ? subjects[0]!.slice(2) : branch.replace(/^[\w-]+\//, '').replace(/[-_]+/g, ' '), body: template ?? '' };
    if (write && commits) {
      const diff = clip(await this.#run(repo, ['diff', '-M', `${baseRef}...refs/heads/${branch}`]), DIFF_KEEP);
      text = parsePrText(await this.#d.writer.write({ cwd: this.#d.checkouts.path(repo), system: PR_SYSTEM, prompt: prPrompt({ branch, base: into, commits: clip(log, 20_000), diff, template }), schema: PR_SCHEMA, options }));
    }
    return { repo, branch, base: into, commits, existing, pushed: remoteTip === tip, template: template !== null, ...text };
  }

  /** Pushes the branch (never forced) and opens its pull request. */
  async createPr({ repo, branch, base, title, body, draft, confirmed }: { repo: string; branch: string; base: string; title: string; body: string; draft: boolean; confirmed: boolean }): Promise<{ url: string }> {
    if (!confirmed) throw new ApiError('needs_confirmation', 'creating a pull request pushes the branch: it needs your confirmation');
    if (!title.trim()) throw new ApiError('no_title', 'write a title');
    const r = await this.#d.checkouts.repo(repo);
    const gh = this.#github(r);
    if (!(await this.#sha(repo, `refs/heads/${branch}`))) throw new ApiError('no_branch', `${repo} has no branch ${branch}`);
    await this.#d.checkouts.write(repo, async () => {
      const p = await this.#d.checkouts.git(repo, ['push', '--quiet', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: NETWORK_MS });
      if (p.code !== 0) throw new ApiError('push_refused', `the push of ${branch} was refused: ${why(p)}`);
    });
    return { url: await this.#d.github.create({ ...gh, base, head: branch, title: title.trim(), body, draft }) };
  }

  async describePr({ pr, options }: { pr: PrRef; options: AgentOptions }): Promise<PrDescription> {
    checkRef(pr);
    const now = await this.#d.github.forWriting(pr);
    const prompt = prPrompt({ branch: now.head, base: now.base, commits: clip(now.commits, 20_000), diff: clip(now.diff, DIFF_KEEP), template: null, current: { title: now.title, body: now.body } });
    const text = parsePrText(await this.#d.writer.write({ cwd: this.#d.checkouts.root, system: PR_SYSTEM, prompt, schema: PR_SCHEMA, options }));
    return { ...text, url: now.url, current: { title: now.title, body: now.body } };
  }

  async updatePr({ pr, title, body, confirmed }: { pr: PrRef; title: string; body: string; confirmed: boolean }): Promise<{ message: string }> {
    if (!confirmed) throw new ApiError('needs_confirmation', 'changing a pull request on GitHub needs your confirmation');
    if (!title.trim()) throw new ApiError('no_title', 'write a title');
    await this.#d.github.editText(checkRef(pr), { title: title.trim(), body });
    return { message: `#${pr.number}'s title and description are updated` };
  }
}
