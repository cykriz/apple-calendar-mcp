# apple-calendar-mcp

Local stdio MCP server (`index.mjs`) that reads and writes the macOS calendar store through EventKit (JXA ObjC bridge, `osascript`). User docs: `README.md`.
Domain knowledge (architecture, module inventory, conventions): skill `.claude/skills/apple-calendar-server/SKILL.md`.

<!-- load-bearing -->
## Stack & Commands

- Runtime: Bun (fallback Node). JavaScript ESM, no TypeScript sources; types via JSDoc + `tsc --checkJs`.
- Package manager: Bun (`bun.lock`). Install: `bun install`.
- Gates (single project, no sub-projects):
  - `bun run lint`: Biome lint + format check + import order (`biome.json`)
  - `bun run format`: apply Biome fixes
  - `bun run typecheck`: `tsc` strict over JS (`tsconfig.json`)
  - `bun run test`: `bun:test` over `test/` (server smoke test via SDK client) and `.claude/hooks/` (plan gate)
  - `bun run check:consistency`: `scripts/check-consistency.mjs` (section references, frontmatter, doc sync, English-only, home paths, no stdout in the server)
  - `bun run check`: all of the above; the pre-commit hook runs it
- Git hooks: `bun run prepare` points git at `scripts/git-hooks`; `bun install` runs it automatically.
- Manual MCP smoke: `npx @modelcontextprotocol/inspector --cli bun index.mjs --method tools/list` (needs Node ≥ 22.19).
- Calendar behaviour is only testable on a real Mac with full Calendars access: README checklist "Checklist for the first test run".
- Env vars (dev only): `PLAN_GATE_DEBUG=<file>` makes the plan gate append each hook payload to `<file>`.

<!-- load-bearing -->
## Hard Project Rules

- R1 Tool parameters reach JXA only as the JSON constant `P` (`jxa()` in `index.mjs`); never interpolate values into script text.
- R2 The server writes nothing to stdout except MCP messages (stdio transport); diagnostics go to stderr.
- R3 Every tool handler is wrapped by `wrap()`, so failures return as `isError` tool results, never as crashes.
- R4 Destructive tools act on exactly one event addressed by `uid`; their description asks for user confirmation.
- R5 Date semantics are defined once in `README.md § Date Rules`; code and tool descriptions follow it.
- R6 Every change to the tool surface (name, parameter, behaviour, error text) updates `README.md § Tools Reference`.
- R7 English only: code, comments, tool descriptions, error messages, docs.
- R8 Runtime dependencies: `@modelcontextprotocol/sdk` (v1 line) and `zod` only. Dev dependencies: `@biomejs/biome`, `typescript`, `@types/bun` only. Anything else needs the user's approval.
- R9 Local only: no network access, no listening port, no credentials.
- R10 Generic only: tracked files name no person and no machine-specific setup (home paths such as `/Users/<name>`, host names, accounts; credentials: R9). Use a placeholder such as `/path/to/apple-calendar` and explain it once, so no information is lost.

<!-- load-bearing -->
## Plan Review (automatic)

- Trigger: every plan in plan mode. The `PreToolUse` hook on `ExitPlanMode` (`.claude/hooks/plan-gate.mjs`) denies until the `plan-reviewer` subagent has reviewed the current plan; the deny reason is `.claude/review/plan-review-protocol.md`.
- Exactly one reviewer run per round, following the steps in `.claude/review/plan-review-protocol.md` (the single source for how the reviewer is launched).

<!-- load-bearing -->
## Code Review (automatic)

- Trigger: a task changed files in the working tree, before reporting it done.
- First run `bun run lint` and `bun run typecheck` yourself and fix what they report.
- Then exactly one `review-changes` run per task via `/review` (`.claude/commands/review.md` holds the exact prompt).
- Runtime gates: the agent only names them. The reviewer lists them under `GATES:`; you run them (`bun run test`, `bun run check:consistency`, …) and report failures.
- Then triage per `CLAUDE.md § Review Triage`.

<!-- load-bearing -->
## Review Triage

- Verify every finding yourself against the code or plan before adopting it; reject it if its anchor or evidence does not hold.
- Fix order per `checks.md § Fix Order`. Decisions that belong to the user go to AskUserQuestion.
- Report to the user: one status line (`Review: <verdict>, <n> adopted, <m> rejected, <k> open`), then only open findings and decisions. Adopted findings are not mentioned; rejected ones on a single line with a one-phrase reason each.
