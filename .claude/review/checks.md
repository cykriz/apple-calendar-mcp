# Code Review Checks

Single source for code-review rules. `review-changes` applies every section to the diff; `plan-reviewer` applies them
to plans via `.claude/plan-review-criteria.md`. Each check is a yes/no question answered with an anchor
(`<File › Symbol>` or `file:line`). Rules that a tool decides are listed under `checks.md § Deliberately not in this file`.

<!-- load-bearing -->
## 2a Structural

- S1 **Deletion inventory.** For every new artifact (file, function, export, parameter, config key, script, section): what concretely breaks if it is removed without replacement? Nothing breaks → finding.
- S2 Does a new parameter only ever receive one value? Does a new abstraction have only one caller?
- S3 Is new state derivable from existing state?
- S4 Is there a silent fallback (empty `catch`, `|| default`, `?? ""`) that hides a failure the caller should see?
- S5 Is there premature generality (options, hooks, config) without a second use?
- S6 Does a new optional field come with evidence that some caller needs it?
- S7 Does the change add a special-case list (if-chains over names/values) where data or a rule would do?
- S8 What does the change remove? A change that only adds deserves a second look for a removal it made obsolete.

<!-- load-bearing -->
## 2b Cognitive

Measured, not estimated. Every value cites the counted lines.
- C1 JS functions: Biome `noExcessiveCognitiveComplexity` (max 15) decides; it is a gate.
- C2 JXA bodies inside template strings (Biome cannot see them): count nesting depth (max brace depth inside the body), decision points (`if`, `else if`, `for`, `while`, `&&`, `||`, `?:`, `catch`) and reading span (lines from first to last use of a local). Flag a body with depth > 3, > 8 decision points, or a local whose reading span exceeds 25 lines.

<!-- load-bearing -->
## Correctness & Bugs

- B1 Does every changed code path still honour `README.md § Date Rules`?
- B2 Are `Date` values built without UTC/local confusion (`new Date("YYYY-MM-DD")` is UTC; `parse()` exists for this)?
- B3 Are ObjC bridge values read through `ObjC.unwrap` (strings), `Number(...)` (enums) or `bool(...)` (BOOL) before JS compares or returns them?
- B4 Can `findCal`/`findEvent` misses surface as `isError` with the not-found text?
- B5 Does every write go through `ekSave`/`ekRemove`, so an invalid interval or a read-only calendar fails as `isError` instead of silently?

<!-- load-bearing -->
## Hard Project Rules

- H1 Does the diff violate any rule in `CLAUDE.md § Hard Project Rules`? Each rule R1–R10 is one check.

<!-- load-bearing -->
## MCP Server Specifics

Target: `@modelcontextprotocol/sdk` v1 line (installed 1.32.x), spec 2026-07-28.
- M1 Are new or touched tools registered with `server.registerTool(name, { title, description, inputSchema, annotations }, handler)` instead of `server.tool(...)`? (`server.tool` is `@deprecated` in `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts`; removed in v2: https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2.html)
- M2 Do annotations match behaviour? Defaults are readOnly=false, destructive=true, idempotent=false, openWorld=true; list tools need `readOnlyHint: true`, `delete_event` `destructiveHint: true`, create/update `destructiveHint: false`, all `openWorldHint: false`. (https://modelcontextprotocol.io/specification/latest/schema#toolannotations)
- M3 Is each tool name 1–128 chars of `[A-Za-z0-9_.-]`, unique, and its description unambiguous about formats, defaults and limits? (https://modelcontextprotocol.io/specification/latest/server/tools)
- M4 Are inputs validated strictly: date strings with a regex or `z.iso.*` instead of bare `z.string()`, bounded numbers, unknown keys rejected (`z.strictObject`)? Spec: "Servers MUST validate all tool inputs." (same URL; https://zod.dev/api)
- M5 If an `outputSchema` is declared, does every success result return matching `structuredContent` plus the same JSON as text? (tools URL)
- M6 Are runtime failures returned as `isError` results and JSON-RPC errors reserved for protocol errors (unknown tool, malformed request)? (tools URL)
- M7 Is the output of list-style tools bounded (range cap, `limit`, truncation note)? Cursor pagination covers only `*/list` methods, not `tools/call`. (https://modelcontextprotocol.io/specification/latest/server/utilities/pagination)
- M8 Is `zod` within the SDK peer range (`^3.25 || ^4`)? (https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/README.md)
- M9 Does the server exit when stdin closes, and does a cancelled request stop its `osascript` child? (https://modelcontextprotocol.io/specification/latest/basic/transports/stdio)

<!-- load-bearing -->
## JXA Specifics

- J1 Is every new value from the client passed through `P` (see `CLAUDE.md § Hard Project Rules` R1) and every helper added to `HELPERS` instead of being repeated per tool body?
- J2 Are `execFile` timeout and `maxBuffer` overruns mapped to an actionable `isError` text (check `error.killed`/`error.signal`)? (https://nodejs.org/api/child_process.html)
- J3 Do EventKit lookups use a predicate (`predicateForEventsWithStartDateEndDateCalendars`) or `calendarItemsWithExternalIdentifier` with `nsDate(...)` values? Loops over all calendars or events instead → performance finding.
- J4 Does the JXA body return plain JSON-serialisable data (no specifiers, no `Date` objects; use `fmt()`)?

<!-- load-bearing -->
## Security

- X1 Does any response include data beyond the event fields documented in `README.md § Tools Reference` (e.g. attendee emails, URLs, internal ids)?
- X2 Does any new code path spawn a process other than `osascript`, read files, or touch the network (`CLAUDE.md § Hard Project Rules` R9)?
- X3 Can a destructive action affect more than the one addressed event (bulk delete by name/date)? Spec: tools URL, "Security Considerations".

<!-- load-bearing -->
## Performance

- P1 Does a tool iterate all calendars or all events where a predicate, a `uid` lookup or the `calendar` parameter would narrow it?
- P2 Does a tool make more than one `osascript` round trip where one script would do?

<!-- load-bearing -->
## Style & Conventions

- Y1 Does new code follow `.claude/skills/apple-calendar-server/SKILL.md § Conventions`?
- Y2 Are names and comments in English and do comments explain why, not what? (Language itself is a gate; this checks meaning.)
- Y3 Are JSDoc types present where `tsc --checkJs` would otherwise infer `any` for exported or handler-facing functions?

<!-- load-bearing -->
## Skill Compliance

- K1 Is every module or function with its own responsibility (new or renamed) listed in `.claude/skills/apple-calendar-server/SKILL.md § Module Inventory`, and is every listed entry still present?

<!-- load-bearing -->
## Documentation Sync

For every change, ask whether a doc must follow. Extend docs only when a statement would otherwise be false or
incomplete, or a reader cannot find something they need. Never document the self-explanatory; never write it twice:
if it already lives somewhere, reference that place.

| Change | Doc that must follow |
|---|---|
| new command, script or git hook | `CLAUDE.md § Stack & Commands` |
| new env var | dev-only → `CLAUDE.md § Stack & Commands`; user-facing → `README.md § Configuration` |
| new/changed tool, parameter, default, error text or date rule | tool `description` in `index.mjs` + `README.md § Tools Reference` (+ `README.md § Troubleshooting` for error texts) |
| new module or responsibility | `.claude/skills/apple-calendar-server/SKILL.md § Module Inventory` |
| new rule | exactly one rule file; others reference it |
| new dependency | `CLAUDE.md § Hard Project Rules` R8 + dependency table in `README.md § Requirements` |
| changelog | none kept in this repo → n/a |

- D1 Does the change make any doc statement false?
- D2 Does a new capability (command, env var, tool, parameter) lack its doc entry per the table?
- D3 Does a doc addition duplicate text that already lives elsewhere?

<!-- load-bearing -->
## Severity Floors

Minimum severity; a finding may be rated higher, never lower.

| Finding | Floor |
|---|---|
| same rule written in two places | high |
| ≈ 8 or more identical lines | medium |
| artifact without a named breakage (S1) | high |
| count or measurement without evidence | medium |
| doc made false by the change (D1) | high |
| new capability without doc entry (D2) | medium |
| violation of a hard project rule (H1) | high |

<!-- load-bearing -->
## Fix Order

1. Deduplicate (rules, code, docs) and delete artifacts without breakage.
2. Then fix behaviour.
3. Then docs and style.

<!-- load-bearing -->
## Deliberately not in this file

- Lint, formatting, import order, cognitive complexity of JS: `bun run lint` (Biome).
- Types: `bun run typecheck`.
- Tool registration and clean stdout: `bun run test` (smoke test).
- Section references, frontmatter, documented tools/scripts/env vars, English-only, home paths, `process.stdout` in the server: `bun run check:consistency`.
- README prose style beyond correctness and duplication.
