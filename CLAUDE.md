# AI Agent Instructions

Guidance for AI coding agents (Claude Code, Codex, Cursor, Aider, Copilot, JetBrains AI, …) in this
repository. `AGENTS.md` is a symlink to this file — edit only `CLAUDE.md`.

## Project

githor: git with AI agents, for someone who works across many repositories at once. Two tabs: **Checkouts**
(every repository under a folder: branch, sync, changes, branches; fetch, update, clean merged branches) and
**Pull requests** (GitHub search by role, filters, checks, conflicts; agents review, fix failed checks and
resolve conflicts). It runs on its own (`githor`: a local server and its page in the browser) and as a
Claudestrator plugin (the same page in the dashboard, the same server as its sidecar). What matters most:
never lose a user's work (no git operation that discards changes without a confirmation), and speed with
dozens of repositories.

| | |
|---|---|
| Languages | TypeScript 5.9 (strict), Node.js ≥ 22 |
| Frameworks | none on the server (`node:http`, `node:child_process`); Preact on the page, bundled by esbuild |
| Data and infrastructure | `git` and `gh` (GitHub CLI) on the machine; `claude` (Claude Code) and `claudestrator` when present |
| Repository shape | one package |

Plan and phases: `docs/plans/githor-plan.md`.

## Commands

Run from the repository root.

| Command | Purpose |
|---------|---------|
| `npm ci` | Install dependencies |
| `npm run dev -- --root <folder>` | Build and start on a folder of checkouts; opens the page (`--no-open` to not) |
| `npm run build` | Server to `dist/`, page to `dist/ui/` |

**Gates** — run in this order for every change.

| Gate | Command |
|------|---------|
| lint | `npm run lint` |
| typecheck / compile | `npm run typecheck` |
| test | `npm test` · one file: `npm run build && node --test dist/test/<name>.test.js` |
| build | `npm run build` |

Environment: none required. `GITHOR_ROOT` is the default folder of checkouts; `gh auth status` must be signed in for
Pull requests.

## Architecture

```
src/cli.ts            githor [--root] [--port] [--no-open] | githor serve --embed (for Claudestrator)
src/shared/           what server and page share: the API contract (types), the agents' models, the theme
src/server/           http + token, exec (process runner), checkouts, github, agents, opener, news (for Claudestrator)
src/ui/               the page: Preact, one file per tab, styles.css with --gh-* tokens
test/                 node:test, against fake runners and throwaway git repositories
```

**Invariants**

- **Every process runs through the `Runner` interface (`src/server/exec.ts`), or `Spawner` for Claude Code's long runs,
  with an argument array, a timeout and a cancel signal; it ends with all it started.** No shell strings: branch names
  and titles come from outside. Tests pass a fake runner. Reference: `checkouts.ts`.
- **Data from git, gh, the claudestrator CLI and the page arrives as `unknown`/text and is parsed once, at the edge.**
  Reference: `github.ts` (`parseSearch`).
- **Nothing destructive without the page's confirmation**: deleting a branch, discarding changes, pushing. The server
  takes `confirmed: true` for those and refuses without it. Reference: `checkouts.ts` (`deleteBranch`).
- **The server listens on 127.0.0.1 only and every API call carries the session token.** The page gets it from its URL.
- **githor imports nothing of Claudestrator.** It talks to it through the `claudestrator` CLI and the plugin contract.
- **The page's colours come only from the `--gh-*` tokens at the top of `src/ui/styles.css`.** Inside Claudestrator,
  the host's theme sets them.

## Workflow settings

| Setting | Value |
|---------|-------|
| Default branch | `main` |
| Remote | `origin` (`git@github.com:appstead/githor.git`) |
| Protected branches | `main` |
| Branch names | `feat/<short-name>`, `fix/<short-name>` |
| Commit format | Conventional Commits — `type: summary`; types `feat` `fix` `refactor` `perf` `test` `docs` `build` `ci` `chore` |
| AI attribution in commits and PRs | none |
| Issue tracker and key | GitHub `#123` |
| Testing policy | `with-change` — every behaviour change ships with tests |
| Test placement | mirrored `test/` tree (`test/<module>.test.ts`) |
| Coverage checker | none |
| Versioning | SemVer in `package.json`, bumped by hand |
| Reports and plans | `docs/audits/` · `docs/plans/` |
| Human language | English for code, comments, logs, commits, PRs and the page; plans in `docs/plans/` may be Ukrainian |

## Rules

`.claude/rules/*.md`. Claude Code loads each rule by itself; a rule with `paths:` frontmatter loads only
while matching files are in play. Other agents: read the matching rule files before starting a task.

| Rule | Loaded | Covers |
|------|--------|--------|
| `ai-rules.md` | always | Rule priority, Karpathy rules, facts over guesses, scope, safety, honest reporting, language, time, performance basics, testing policy |
| `principles.md` | always | SOLID, KISS, DRY, YAGNI, composition |
| `refactoring.md` | always | Never mix refactor and feature; what is not refactoring |
| `git.md` | always | Commits, branches, history safety, attribution, this repository's GitHub account |
| `comments.md` | source files | Why-only comments, length limit, what never to touch |
| `security.md` | source, env files | Trust boundaries, injection, secrets, least privilege |
| `errors.md` | source files | Never lose an error, context, expected vs unexpected, timeouts |
| `testing.md` | test files | Test quality bar, determinism, doubles, failing tests |
| `versioning.md` | version manifests | SemVer criteria |
| `typescript.md` | `*.ts`, `*.tsx` | Strict types, boundaries, the page and the server apart |
| `git-ops.md` | `src/server/**` | How githor runs git and gh: speed, safety, what it never does |

Personal, machine-only preferences (gitignored, optional — priority 2 in `ai-rules.md`):
@AI_PERSONAL_RULES.local.md

## Skills and shorthands

`.claude/skills/<name>/SKILL.md`. A shorthand typed by the user runs its skill.

| Shorthand | Skill | Does |
|-----------|-------|------|
| `sbc` | `switch-branch-commit` | Move uncommitted work onto a new branch and commit it there; no push, no PR |
| `rmc` | `resolve-merge-conflicts` | Resolve merge / rebase / cherry-pick conflicts keeping both sides' intent, then run the gates |
| `dmmb` | `delete-merged-branches` | Find branches already in the default branch (incl. squash / rebase merges); delete after confirmation |
| `ca [path]` | `code-audit` | Read-only audit → tracker-ready cards in the reports directory |
| `wt` | `write-tests` | Write the tests the current branch is missing — plan first, then write and run |
| `kit` | `init-kit` | Fill this `CLAUDE.md` by scanning the repository; open questions listed with recommended answers |
| `tp <task>` · `tpmd <task>` | `task-plan` | Implementation plan for a ticket or description — in the chat, or written to the plans directory |
| `fix <bug>` | `bug-fix` | Reproduce → failing regression test → root cause → minimal fix → verify → report |
| — | `large-refactoring` | Plan and run a multi-step refactor (Strangler Fig, safety checklist) |
