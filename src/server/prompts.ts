// What githor tells Claude Code when it runs it itself. With Claudestrator, its scenarios' own instructions apply.

export function reviewPrompt({ url, head, base }: { url: string; head: string; base: string }): string {
  return [
    `Review the pull request ${url} (${head} into ${base}). Read it with \`gh pr view ${url}\` and \`gh pr diff ${url}\`;`,
    'read the code around the changes in this repository where you need context.',
    'Change nothing: no edits, no commits, no comments on GitHub.',
    'Report what you find, most severe first, each as: severity (blocker, major, minor), file:line, the problem, and the fix.',
    'Only real problems: correctness, security, data loss, broken contracts, missing tests for changed behaviour. No style nits.',
    'End with one line: the verdict (approve, or changes needed) and why.',
  ].join('\n');
}

export function fixChecksPrompt({ url, logs }: { url: string; logs: string }): string {
  return [
    `The checks of the pull request ${url} fail. This folder is a worktree at its head. Make them pass.`,
    'The end of each failed job\'s log follows. Find the cause in the code, fix it where it is (not by skipping, loosening',
    'or deleting a test or a check), and keep the change as small as the fix needs.',
    'Do not commit, push or switch branches: githor commits what you change and asks before it pushes.',
    'When done, say in two or three lines what failed and what you changed.',
    '',
    '--- failed checks ---',
    logs.trim() || '(no log could be read: run `gh pr checks` to see which checks fail)',
  ].join('\n');
}

export function conflictPrompt({ url, base, files }: { url: string; base: string; files: readonly string[] }): string {
  return [
    `Merging ${base} into the pull request ${url} left conflicts in this worktree, in:`,
    ...files.map((f) => `- ${f}`),
    'Resolve each conflict so that the result keeps the intent of both sides: read both sides and the code around them,',
    `and \`git log\` of the lines in ${base} and in the pull request when the intent is unclear. Remove every conflict marker.`,
    'Change nothing else. Do not commit, push, or run git add: githor checks that no marker is left, commits the merge,',
    'and asks before it pushes. When done, say for each file in a line how you resolved it.',
  ].join('\n');
}

/** For a commit message: written in the repository's own style, which its recent subjects show. */
export const COMMIT_SYSTEM = [
  'You write git commit messages. You get the diff of what will be committed, the branch, and the subjects of the',
  "repository's recent commits. Follow their style: Conventional Commits (type(scope): …) when they use it, their",
  'language, their capitalisation. The subject says what the change does, imperative, at most 72 characters, no full',
  'stop. The body is empty for a small, obvious change; otherwise a few short lines on why and what, wrapped at 72,',
  'no list of every file. Never mention an AI, an assistant, or who wrote it.',
].join('\n');

export function commitPrompt({ branch, recent, diff }: { branch: string | null; recent: readonly string[]; diff: string }): string {
  return [
    `Branch: ${branch ?? '(detached HEAD)'}`,
    '',
    'Recent commit subjects of this repository:',
    ...(recent.length ? recent.map((s) => `- ${s}`) : ['(none yet)']),
    '',
    'What will be committed:',
    diff.trim() || '(an empty diff)',
  ].join('\n');
}

/** For a pull request: what a reviewer needs, in the repository's template when it has one. */
export const PR_SYSTEM = [
  'You write the title and description of a GitHub pull request from its commits and its diff.',
  'The title says what the pull request does, at most 70 characters; when the commits follow Conventional Commits, so',
  'does the title. The description, in GitHub Markdown, says why the change is made and what it changes, what a',
  'reviewer should look at closely, and how it was or can be tested, as far as the diff shows it. When a template is',
  'given, fill in its sections and keep its headings and checkboxes; leave a section you cannot fill with a short',
  '"n/a" rather than inventing. No list of every file, nothing the diff does not show, no mention of an AI or',
  'an assistant.',
].join('\n');

export function prPrompt({ branch, base, commits, diff, template, current }: { branch: string; base: string; commits: string; diff: string; template: string | null; current?: { title: string; body: string } }): string {
  return [
    `Pull request: ${branch} into ${base}`,
    ...(current ? ['', 'Its title and description now (rewrite them; keep links to issues and anything a person wrote that the diff cannot tell):', `Title: ${current.title}`, current.body.trim() || '(no description)'] : []),
    '',
    'Commits:',
    commits.trim() || '(none)',
    '',
    ...(template ? ["The repository's pull request template:", template.trim(), ''] : []),
    'Diff:',
    diff.trim() || '(an empty diff)',
  ].join('\n');
}

export function rebasePrompt({ branch, onto, commit, files }: { branch: string; onto: string; commit: string; files: readonly string[] }): string {
  return [
    `Rebasing ${branch} onto ${onto} stopped with conflicts while applying the commit "${commit}", in:`,
    ...files.map((f) => `- ${f}`),
    `Resolve each conflict so that the result is what this commit would have done had it been written on top of ${onto}:`,
    `keep what ${onto} changed and add this commit's intent. Read both sides and the code around them, and \`git log\``,
    'of the lines when the intent is unclear. Remove every conflict marker. Change nothing else. Do not run git add,',
    'commit, rebase or push: githor checks that no marker is left and continues the rebase.',
    'When done, say for each file in a line how you resolved it.',
  ].join('\n');
}
