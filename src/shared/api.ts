// What the page may ask the server, and what it gets back. Types only: the page imports them through esbuild, the
// server through tsc, and neither runs this file.
import type { Prefs } from './prefs.js';

/** Where a repository's `origin` points, when it is on a forge githor knows. */
export interface Remote {
  host: string;
  owner: string;
  name: string;
}

export interface Changes {
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
}

/** A repository under the root folder, as `git status` sees it now. */
export interface Repo {
  name: string;
  /** The current branch; null when HEAD is detached. */
  branch: string | null;
  head: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Its upstream was deleted on the remote (usually: the pull request was merged). */
  gone: boolean;
  changes: Changes;
  /** `origin`'s default branch (`origin/HEAD`), else `main` or `master` when one exists; null: none known. */
  defaultBranch: string | null;
  remote: Remote | null;
  /** Why git could not read it; the other fields are then empty. */
  error?: string;
}

export interface Branch {
  name: string;
  current: boolean;
  upstream: string | null;
  gone: boolean;
  ahead: number;
  behind: number;
  /** In the default branch's history: deleting it loses nothing. */
  merged: boolean;
  /** For a gone branch, its commits whose change is in no commit of the default branch; null: not counted, or unknown. */
  unique: number | null;
  /** The unfinished Claudestrator task that works on it here. */
  task?: { id: string; title: string };
  /** Its last commit, in seconds since the epoch (UTC). */
  committedAt: number;
}

/** A branch *Clean merged branches* would delete, and why. */
export interface CleanCandidate {
  repo: string;
  branch: string;
  why: 'merged' | 'gone';
  /**
   * Its commits whose change is in no commit of the default branch (`git cherry`): lost when it is deleted. 0 for a
   * merged one; null when git could not tell.
   */
  unique: number | null;
}

/** What one repository made of an action on many. */
export interface RepoOutcome {
  repo: string;
  ok: boolean;
  message: string;
}

export type PrTab = 'assigned' | 'review' | 'mine' | 'open' | 'drafts';
export type ReviewState = 'approved' | 'changes' | 'required' | 'none';
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none';
export type MergeState = 'mergeable' | 'conflicting' | 'unknown';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export interface PullRequest extends PrRef {
  title: string;
  url: string;
  author: string;
  draft: boolean;
  review: ReviewState;
  checks: ChecksState;
  /** Of its last commit's checks: how many failed, of how many; 0 of 0 when GitHub does not count them. */
  failedChecks: number;
  totalChecks: number;
  merge: MergeState;
  /** Its base has commits it lacks, and the repository wants it up to date before a merge. */
  behind: boolean;
  /** Your own review is asked for. */
  asked: boolean;
  labels: string[];
  /** ISO 8601, UTC. */
  updatedAt: string;
  head: string;
  base: string;
  /** Its branch is in another repository: githor's agents cannot push to it. */
  fork: boolean;
  /** The checkout of its repository under the root folder, by name; null: none. */
  local: string | null;
}

export type AgentKind = 'review' | 'fix-checks' | 'resolve-conflict' | 'rebase';
export type Engine = 'claudestrator' | 'claude';
export type RunState = 'running' | 'awaiting-push' | 'done' | 'failed' | 'stopped';

/** An agent's work on a pull request or a local branch: a Claudestrator task, or Claude Code run by githor itself. */
export interface Run {
  id: string;
  kind: AgentKind;
  engine: Engine;
  /** The pull request it works on; none for a rebase of a local branch. */
  pr?: PrRef & { title: string; url: string };
  /** The local branch it works on, for `rebase`: in which checkout, and onto what. */
  branch?: { repo: string; name: string; onto: string };
  state: RunState;
  /** What it is doing or what came of it, in a line. */
  status: string;
  /** The Claudestrator task, for `engine: 'claudestrator'`. */
  taskId?: string;
  startedAt: string;
  endedAt?: string;
  /** What a push would send, for `awaiting-push`: `git diff --stat` of the commit. */
  pending?: string;
  /** The push replaces the branch on origin (a rebase): forced, with a lease on what it was. */
  force?: boolean;
}

export interface Scenario {
  id: string;
  label: string;
  description: string;
}

/** An account `gh` is signed in to; the active one of its host is what every `gh` on this machine acts as. */
export interface GhAccount {
  host: string;
  login: string;
  active: boolean;
  /** Its token still works. */
  ok: boolean;
}

/** The accounts `gh` knows, as they are now (`gh auth switch` in a terminal changes them under githor). */
export interface GhAccounts {
  accounts: GhAccount[];
  error?: string;
}

export interface Tools {
  git: boolean;
  gh: { ok: boolean; user: string | null; error?: string };
  claude: boolean;
  /** The `claudestrator` command found, and the workspace it would run in; null: not found. */
  claudestrator: { command: string; workspace: string | null } | null;
}

export type FileKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'typechange' | 'untracked' | 'conflicted';

/** A changed file of a checkout, as `git status` sees it. */
export interface FileChange {
  path: string;
  /** Where a renamed file was. */
  from?: string;
  kind: FileKind;
  /** Something of it is in the index, and something only in the working tree. */
  staged: boolean;
  unstaged: boolean;
  /** Lines added and deleted against HEAD; null for a binary or untracked file. */
  adds: number | null;
  dels: number | null;
}

export interface CommitMessage {
  subject: string;
  body: string;
}

export interface PrText {
  title: string;
  body: string;
}

/** What creating a pull request from a branch would do, and the text written for it. */
export interface PrDraft extends PrText {
  repo: string;
  branch: string;
  base: string;
  /** Commits of the branch that are not in the base. */
  commits: number;
  /** The open pull request of this branch, when there is one already. */
  existing: string | null;
  /** The branch is on origin as it is here: creating it pushes nothing. */
  pushed: boolean;
  /** The repository's pull request template was followed. */
  template: boolean;
}

/** A pull request's description written anew, next to the one it has. */
export interface PrDescription extends PrText {
  url: string;
  current: PrText;
}

export type OpenApp = 'finder' | 'terminal' | 'editor';
export type PrAction = 'checkout' | 'update-branch' | 'rerun-failed' | 'ready' | 'draft';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AgentOptions {
  model: string;
  effort: Effort;
}

/** Something the plugin has for you, shown in Claudestrator's Home; `page` and `id` are where it opens. */
export interface NewsItem {
  page: 'pulls' | 'checkouts';
  id: string;
  title: string;
  text: string;
  action: string;
}

/** The answer to `GET /claudestrator/news`. `you`: it waits for you; `run`: an agent is at it. */
export interface News {
  title: string;
  count: number;
  tone: 'you' | 'run' | 'plain';
  items: NewsItem[];
}

/** Every method: its params and its result. A method that changes something destructive takes `confirmed: true`. */
export interface Methods {
  /** `prefs`: null when none are kept yet. `refresh`: look for the tools again (you signed in meanwhile). */
  overview: { params: { refresh: boolean }; result: { root: string; version: string; tools: Tools; prefs: Prefs | null } };
  setPrefs: { params: { prefs: Prefs }; result: Prefs };
  /** `fetchedAt`: when the repository fetched longest ago was fetched; null: none ever was. */
  checkouts: { params: Record<string, never>; result: { repos: Repo[]; at: string; fetchedAt: string | null } };
  branches: { params: { repo: string }; result: Branch[] };
  fetchAll: { params: Record<string, never>; result: RepoOutcome[] };
  updateRepo: { params: { repo: string }; result: RepoOutcome };
  /** The current branch to origin, as it is; never forced. */
  pushRepo: { params: { repo: string; confirmed: boolean }; result: RepoOutcome };
  updateMain: { params: Record<string, never>; result: RepoOutcome[] };
  cleanCandidates: { params: Record<string, never>; result: CleanCandidate[] };
  cleanBranches: { params: { items: CleanCandidate[]; confirmed: boolean }; result: RepoOutcome[] };
  checkout: { params: { repo: string; branch: string }; result: RepoOutcome };
  deleteBranch: { params: { repo: string; branch: string; force: boolean; confirmed: boolean }; result: RepoOutcome & { unmerged?: boolean } };
  open: { params: { repo: string; app: OpenApp }; result: null };
  accounts: { params: Record<string, never>; result: GhAccounts };
  switchAccount: { params: { host: string; login: string }; result: GhAccounts };
  pulls: { params: { tab: PrTab; refresh: boolean }; result: { counts: Record<PrTab, number>; total: number; items: PullRequest[]; owners: string[]; at: string } };
  prAction: { params: { pr: PrRef; action: PrAction; confirmed: boolean }; result: { message: string } };
  scenarios: { params: Record<string, never>; result: Scenario[] };
  startAgent: { params: { pr: PrRef; kind: AgentKind; scenario: string | null; options: AgentOptions }; result: Run };
  runs: { params: Record<string, never>; result: Run[] };
  runLog: { params: { id: string; from: number }; result: { text: string; next: number } };
  stopRun: { params: { id: string }; result: null };
  pushRun: { params: { id: string; confirmed: boolean }; result: Run };
  dismissRun: { params: { id: string }; result: null };
  changes: { params: { repo: string }; result: FileChange[] };
  suggestCommit: { params: { repo: string; paths: string[]; options: AgentOptions }; result: CommitMessage };
  commit: { params: { repo: string; paths: string[]; message: string; push: boolean; confirmed: boolean }; result: RepoOutcome };
  prDraft: { params: { repo: string; branch: string; base: string | null; write: boolean; options: AgentOptions }; result: PrDraft };
  createPr: { params: { repo: string; branch: string; base: string; title: string; body: string; draft: boolean; confirmed: boolean }; result: { url: string } };
  describePr: { params: { pr: PrRef; options: AgentOptions }; result: PrDescription };
  updatePr: { params: { pr: PrRef; title: string; body: string; confirmed: boolean }; result: { message: string } };
  rebase: { params: { repo: string; branch: string; options: AgentOptions }; result: Run };
}

export type Method = keyof Methods;

/** The server's answer: the result, or an error with a stable code the page may branch on. */
export type Reply<M extends Method> = { ok: true; result: Methods[M]['result'] } | { ok: false; code: string; message: string };
