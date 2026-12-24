// What the server answers in the page's tests: one value of each kind, changed by what a test passes.
import type { Branch, PullRequest, Repo, Run, Tools } from '../../src/shared/api';

export const tools = (over: Partial<Tools> = {}): Tools => ({ git: true, gh: { ok: true, user: 'me' }, claude: true, claudestrator: null, ...over });

export const repo = (over: Partial<Repo> = {}): Repo => ({
  name: 'api',
  branch: 'main',
  head: 'abc1234',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  gone: false,
  changes: { staged: 0, modified: 0, untracked: 0, conflicted: 0 },
  defaultBranch: 'main',
  remote: { host: 'github.com', owner: 'acme', name: 'api' },
  ...over,
});

export const branch = (over: Partial<Branch> = {}): Branch => ({ name: 'feat/x', current: false, upstream: 'origin/feat/x', gone: false, ahead: 0, behind: 0, merged: false, unique: null, committedAt: 0, ...over });

export const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  owner: 'acme',
  repo: 'api',
  number: 7,
  title: 'Add things',
  url: 'https://github.com/acme/api/pull/7',
  author: 'alice',
  draft: false,
  review: 'none',
  checks: 'passing',
  failedChecks: 0,
  totalChecks: 0,
  merge: 'mergeable',
  behind: false,
  asked: false,
  labels: [],
  updatedAt: new Date().toISOString(),
  head: 'feat/things',
  base: 'main',
  fork: false,
  local: 'api',
  ...over,
});

export const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  kind: 'fix-checks',
  engine: 'claude',
  pr: { owner: 'acme', repo: 'api', number: 7, title: 'Add things', url: 'https://github.com/acme/api/pull/7' },
  state: 'running',
  status: 'Claude Code works',
  startedAt: new Date().toISOString(),
  ...over,
});

/** A rebase of a local branch: no pull request. */
export function rebaseRun(over: Partial<Run> = {}): Run {
  const { pr: _pr, ...rest } = run({ kind: 'rebase', status: 'rebasing' });
  return { ...rest, branch: { repo: 'api', name: 'feat/x', onto: 'main' }, ...over };
}

/** The runs as a page is given them when a test is not about them. */
export const noRuns = { runs: [], watched: null, watch: () => undefined };

export const counts = { assigned: 0, review: 0, mine: 0, open: 0, drafts: 0 };
