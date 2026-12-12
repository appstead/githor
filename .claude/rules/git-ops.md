---
paths:
  - "src/server/**"
---

# How githor runs git and gh

- One process per fact, batched: `git for-each-ref` with a `--format` gives every branch with its upstream and
  ahead/behind in one call; `git status --porcelain=v2 --branch` gives the current branch, sync and changes in one.
  Never one git call per branch.
- Read-only commands may run in parallel across repositories (bounded). Commands that write to one repository run
  one at a time for that repository (a per-repository queue): two writes never race on `.git/index.lock`.
- Every command has a timeout; network ones (`fetch`, `pull`, `push`, `gh`) a longer one. A timeout is reported as
  such for that repository and does not fail the others.
- `GIT_TERMINAL_PROMPT=0` and `GH_PROMPT_DISABLED=1` for every call: githor never waits on a prompt it cannot show.
- Never discards work: no `reset --hard`, `checkout -- .`, `clean -f`, `branch -D` or force push unless the page sent
  `confirmed: true` for exactly that action; `api.ts` refuses such a request before any module runs. Updates are
  fast-forward only (`pull --ff-only`, `fetch origin main:main`).
- A branch is "gone" when its upstream was deleted (`[gone]` in `%(upstream:track)`); "merged" when it is in the
  default branch's history. Only these are offered by *Clean merged branches*, the current branch never.
- An agent's work happens in a worktree of its own outside the repository (`githor-worktrees/<repo>-<run>` in the
  system's temporary folder: Claude Code refuses to write under any `.git` folder), never in the user's working
  tree; githor removes it when the run ends.
- `gh` output is read with `--json` or `gh api graphql`, never by parsing its human output.
