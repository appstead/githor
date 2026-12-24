<p align="center"><img src="docs/art/banner.png" alt="githor: git across all your repositories, with AI agents" width="100%"></p>

# githor

Git across the repositories of a folder, with AI agents. Two tabs:

- **Pull requests**: GitHub's search where those repositories come from: *Review asked*, *Assigned to me*, *Mine*,
  *All open*, *Drafts*, with their counts; a search, and a *Filter* by repository, checks, author, labels, drafts and
  conflicts. Each row has one button, what the pull request needs next (*Start review*, *Fix the checks*, *Resolve and
  push*, *Update branch*, *Open on GitHub*), and everything else under *…*: the agents, their model and effort,
  *Checkout locally*, *Re-run failed checks*, *Ready for review* / *Convert to draft*.
- **Checkouts**: every repository right under the folder: branch, changes, ↑/↓ against its upstream, and what it needs:
  *Commit*, *Push*, *Pull*. *Fetch all*, *Update every main* (fast-forward only), *Clean merged branches* (merged and
  gone, you pick). Opened, its branches, each with what it is (here now, a Claudestrator task's, merged, gone from
  GitHub and how many commits are only here) and *Open a pull request*, *Rebase*, *Switch to it*, *Delete*. Finder, a
  terminal and the editor are under *…*.

What agents do is in cards under either table: a log to watch, *Stop*, and *Push…* once they are done. `/` goes to the
search, `r` reads the page again.

## Run it

Needs Node.js 22+, `git`, and `gh` signed in (`gh auth login`). Agents need Claude Code (`claude`) or Claudestrator.

```sh
npm ci
npm run dev -- --root ~/work        # or: GITHOR_ROOT=~/work npm run dev
```

It listens on 127.0.0.1 with a token of its own and opens its page, the token in the link's fragment (stdout shows only
the address). `--port <n>` picks the port; `--no-open` does not open the browser and prints the link with its token.
`GITHOR_TERMINAL` names the terminal app (macOS: `iTerm`, `Warp`), `GITHOR_EDITOR` the editor command (`code`;
`code.cmd` on Windows).

## Agents

| | With Claudestrator | Without |
|---|---|---|
| Start review | A Claudestrator task with the scenario you pick (any that takes a pull request, ccpr's included) | Claude Code reads the diff and writes a report; it changes nothing |
| Fix failed checks | githor's `githor-fix-checks` scenario, when Claudestrator lists it | Claude Code fixes them in a worktree |
| Resolve merge conflict | githor merges the base in a worktree, Claude Code resolves the markers | the same |
| Rebase (Checkouts, a branch) | githor rebases onto origin's default branch in a worktree, Claude Code resolves each commit's conflicts | the same |

githor's own runs work in a worktree of their own, in `githor-worktrees/<pid>/` of the temporary folder (a folder only
you may enter; your working tree is never touched), commit what changed, and push only when you confirm. A review
reads the pull request's head in such a worktree, or only its diff when there is no checkout of its repository.
Claude Code gets exactly the tools a run needs (reading; editing for a fix) and none of the folder's own settings,
hooks or MCP servers, so a pull request's `.claude/` runs nothing; it runs no commands. Each step has an hour; Stop
ends it at any step, and when githor ends its runs end and their worktrees go. Only a rebase replaces a branch on
origin, with `--force-with-lease` to the commit githor saw, and only when every commit origin has on it was rebased;
every other push is plain. Model and effort in a pull request's *…* menu apply to them; a Claudestrator scenario sets its own.

What you pick (the agents' model and effort, the review scenario, the model Claude Code writes with) is kept in
`~/.githor/prefs.json`, so it is there at the next start, in the browser and inside Claudestrator alike.

## The GitHub account

In the header: the account `gh` acts as (the active one of github.com), with a red dot once its token fails. Its
menu switches to another account `gh` is signed in to, with `gh auth switch --hostname <host> --user <login>`: for every
`gh` on the machine, as in a terminal. A switch made in a terminal shows within seconds (githor asks `gh auth status`
again only once gh's `hosts.yml` changed), and *Pull requests* reloads as the new account.

## Writing with AI

Claude Code writes, in a one-shot call with no tools (a fraction of a cent on Sonnet), what you then edit:

- *Commit* on a repository with changes: pick the files, write or generate the message (in the style of the
  repository's recent commits), commit, and push if you like.
- *Open a pull request* on a branch: the commits against the base, the repository's PR template, title and description;
  githor pushes the branch first if origin does not have it.
- *Write description…* in a pull request's *…* menu: a new title and description beside the current ones, applied
  only when you confirm.

## In Claudestrator

githor is a Claudestrator plugin too (`library.yaml`): the same pages in the dashboard, under *Git* in its side rail, served by the
same server as the plugin's backend (`githor serve --embed`), in the dashboard's theme and under its header, which has the
account and the refresh. What waits for you there (changes to push, pull requests that ask your review) is in the side
rail and on Home: Claudestrator asks `GET /claudestrator/news` once a minute, and GitHub is searched every three. See `docs/plans/githor-plan.md`.
