// What githor has for you, for Claudestrator's side rail, its Home and the phone: changes that wait for your push, then
// the pull requests that ask your review. It is asked every minute, so GitHub is searched once in a few.
import type { News, NewsItem, PullRequest, Run } from '../shared/api.js';

const FRESH_MS = 3 * 60_000;
const MOST = 5;

export interface NewsDeps {
  runs: () => Promise<Run[]>;
  /** The open pull requests that ask your review: how many there are, and the first of them. */
  asked: () => Promise<{ total: number; items: PullRequest[] }>;
  now?: () => number;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const where = (r: Run): string => (r.pr ? `${r.pr.repo} #${r.pr.number}` : r.branch ? `${r.branch.name} in ${r.branch.repo}` : r.id);
const WAITS: Record<Run['kind'], string> = { review: 'A review is done', 'fix-checks': 'The checks are fixed', 'resolve-conflict': 'The conflicts are resolved', rebase: 'The rebase is done' };
const WORKS: Record<Run['kind'], string> = { review: 'Reviewing', 'fix-checks': 'Fixing the checks of', 'resolve-conflict': 'Resolving conflicts on', rebase: 'Rebasing' };

function pullItem(p: PullRequest): NewsItem {
  const checks = p.merge === 'conflicting' ? 'conflicts' : p.checks === 'failing' ? (p.failedChecks ? `${p.failedChecks} of ${plural(p.totalChecks, 'check')} fail` : 'checks fail') : p.checks === 'passing' ? 'checks pass' : p.checks === 'pending' ? 'checks run' : '';
  const action = p.merge === 'conflicting' ? 'Resolve' : p.checks === 'failing' ? 'Fix' : 'Review';
  return { page: 'pulls', id: `${p.owner}/${p.repo}#${p.number}`, title: p.title, text: [`${p.repo} #${p.number}`, checks].filter(Boolean).join(' · '), action };
}

export class NewsReader {
  readonly #d: NewsDeps;
  #asked: { at: number; value: { total: number; items: PullRequest[] } } | null = null;

  constructor(deps: NewsDeps) {
    this.#d = deps;
  }

  /** Something was done to a pull request: GitHub is searched again at the next question. */
  forget(): void {
    this.#asked = null;
  }

  async #reviews(): Promise<{ total: number; items: PullRequest[] }> {
    const now = (this.#d.now ?? Date.now)();
    if (this.#asked && now - this.#asked.at < FRESH_MS) return this.#asked.value;
    // gh signed out, or no network: the runs are news all the same, and the page itself says what is wrong.
    const value = await this.#d.asked().catch(() => ({ total: 0, items: [] }));
    this.#asked = { at: now, value };
    return value;
  }

  /** Null: nothing to say. */
  async read(): Promise<News | null> {
    const [runs, asked] = await Promise.all([this.#d.runs(), this.#reviews()]);
    const push = runs.filter((r) => r.state === 'awaiting-push');
    const items = [...push.map((r): NewsItem => ({ page: r.branch ? 'checkouts' : 'pulls', id: `run:${r.id}`, title: `${WAITS[r.kind]}: ${where(r)}`, text: 'Nothing is pushed until you say so', action: 'Push' })), ...asked.items.map(pullItem)].slice(0, MOST);
    if (push.length) return { title: `${plural(push.length, 'change')} ${push.length === 1 ? 'waits' : 'wait'} for your push`, count: push.length + asked.total, tone: 'you', items };
    if (asked.total) return { title: `${plural(asked.total, 'pull request')} to review`, count: asked.total, tone: 'plain', items };
    const working = runs.filter((r) => r.state === 'running');
    if (working.length) return { title: working.length === 1 ? `${WORKS[working[0]!.kind]} ${where(working[0]!)}` : `${working.length} agents at work`, count: working.length, tone: 'run', items: [] };
    return null;
  }
}
