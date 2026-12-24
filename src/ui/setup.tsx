// What is left before a page works, step by step: drawn by Claudestrator in its header's place, by githor on its own.
import type { Tools } from '../shared/api';
import { Icon } from './components';
import type { Setup, SetupStep } from './host';

/** Checkouts needs git; Pull requests a GitHub CLI that is signed in too. Null: nothing is left. */
export function setupOf({ tools, version, page }: { tools: Tools; version: string; page: 'pulls' | 'checkouts' }): Setup | null {
  const forPulls = page === 'pulls';
  if (tools.git && (!forPulls || tools.gh.ok)) return null;
  const step = (s: SetupStep): SetupStep => s;
  const git = tools.git
    ? step({ title: 'Git is here', text: 'Your checkouts work already.', state: 'done' })
    : step({ title: 'Install Git', text: 'githor runs the git of this machine, and finds none.', state: 'now', action: { id: 'again', label: 'Check again' } });
  const gh = step({
    title: 'Sign in to GitHub',
    text: `Run gh auth login in a terminal: the sign-in stays on this machine. ${tools.gh.error ?? ''}`.trim(),
    state: tools.git ? 'now' : 'later',
    ...(tools.git && { action: { id: 'again', label: 'Check again' } }),
  });
  return {
    title: 'Git needs one more step',
    text: tools.git ? 'Sign in once, and your pull requests show here.' : 'Install it, and your repositories show here.',
    steps: [step({ title: 'githor is installed', text: `Version ${version}`, state: 'done' }), git, ...(forPulls ? [gh] : [])],
  };
}

export function SetupScreen({ setup, busy, onAgain }: { setup: Setup; busy: boolean; onAgain: () => void }) {
  return (
    <section class="setup">
      <h1>{setup.title}</h1>
      <p class="muted">{setup.text}</p>
      <ol>
        {setup.steps.map((s) => (
          <li key={s.title} class={s.state}>
            <Icon name={s.state === 'done' ? 'done' : 'todo'} size={18} />
            <div class="grow">
              <b>{s.title}</b>
              <span>{s.text}</span>
            </div>
            {s.action && (
              <button class="btn primary" disabled={busy} onClick={onAgain}>
                {busy && <span class="spinner" />}
                {s.action.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
