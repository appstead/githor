---
paths:
  - "**/*.{ts,tsx}"
---

# TypeScript

## Safety

- Strict tsconfig: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`. Never loosen them to pass.
- No `any`. Data from outside — `git`/`gh` output, `claudestrator --json`, HTTP request bodies, the page's messages —
  is `unknown` or text and is parsed once, at the edge, into the types of `src/shared/api.ts`.
- One intended type per value; normalize at the boundary instead of passing `string | boolean` along.
- Discriminated unions with an exhaustive `switch` and a `never` default for API methods, run states and actions.
- `interface` for object contracts, `type` for unions and function types. `Readonly` where practical.

## Server and page apart

- `src/server/` and `src/cli.ts` run in Node: `node:` imports, no DOM. `src/ui/` runs in the browser: DOM, Preact, no
  Node types. Both import only types from `src/shared/`.
- The page calls the server only through `src/ui/api.ts`, which is typed by `src/shared/api.ts`: a method is added
  there first (contract first), then served and called.
- Functions with 3+ inputs take an options object.

## Speed

- No `*Sync` I/O in the server after start-up.
- Run per-repository work in parallel with a bound (`exec.ts` → `limit`), never one repository after another, and
  never unbounded.
- The page renders lists of a hundred rows without measurable lag: keyed rows, no work per row on every keystroke
  that could be done once per data change.
