---
name: apple-calendar-server
description: Architecture, module inventory and conventions of the apple-calendar MCP server (index.mjs, EventKit via JXA/osascript). Load before changing or reviewing index.mjs, adding a tool, or touching the JXA helpers. Not for review rules (.claude/review/checks.md) or commands and hard rules (CLAUDE.md).
---

# apple-calendar-server

## Architecture

```
MCP client ──stdio──▶ McpServer (index.mjs)
                        └─ tool handler = wrap(fn)          JSON text result | isError; passes extra.signal
                             └─ jxa(body, params, signal)   HELPERS + `const P = <JSON>` + body; osascriptError on failure
                                  └─ execFile osascript -l JavaScript -e <script>  (limits: `jxa` options)
                                       └─ EventKit via ObjC bridge (full Calendars access; all six tools)
```

Data model: the event object returned by every event tool is defined in `README.md § Tools Reference` (subsection
"The event object"); date semantics in `README.md § Date Rules`. Events are addressed by `uid`, calendars by name
(first match wins).

<!-- load-bearing -->
## Module Inventory

| Module | Responsibility |
|---|---|
| `index.mjs › HELPERS` (`parse`, `dayAfter`, `fmt`, `toEvent`, `nsDate`, `jsDate`, `bool`, `ekToEvent`, `ekAccess`, `ekStore`, `ekCals`, `findCal`, `findEvent`, `ekCommit`, `ekSave`, `ekRemove`, `ekEvents`, `findOccurrence`, `ekDeleteOccurrence`, `setRange`, `calDays`, `updateSpan`) | JXA prelude shared by all tool bodies; purpose of the main helpers in `README.md § How It Works` |
| `index.mjs › jxa` | builds and runs a script, parses its JSON stdout |
| `index.mjs › osascriptError` | maps an `execFile` failure (maxBuffer, timeout, signal, exit code) to a short text without the script |
| `index.mjs › wrap` | handler adapter: result → text content (indented unless `pretty(args)` is false), error → `isError`; hands the request's `AbortSignal` to the tool |
| `index.mjs › spanDays` | day span of a `list_events` range, for the range cap |
| `index.mjs › checkListArgs`, `shapeEvents`, `shortEvent`, `collapseSeries` | `list_events` in Node: rejects conflicting options; `excludeCalendars`, `query`, `collapseRecurring`, `limit` and the short form |
| `index.mjs › list_calendars` … `delete_event` | the six tools (one registration each) |
| `.claude/hooks/plan-gate.mjs › decide` | plan gate decision over the transcript |
| `.claude/hooks/plan-gate.test.mjs` | gate decision and fail-open tests incl. termination |
| `scripts/check-consistency.mjs` | mechanical review rules |
| `test/helpers.mjs › connect` | starts the server over stdio for tests, optionally with extra env |
| `test/server.smoke.test.mjs` | server starts, lists tools with annotations, reports the `package.json` version |
| `test/tools.test.mjs` | input rejections, `osascript` error mapping incl. the no-access text, `query` filter, truncation, short form, notes cut, calendar filters, `collapseRecurring`, `verbose` and cancellation against a stub `osascript` |
| `scripts/git-hooks/pre-commit` | runs `bun run check` before each commit |

<!-- load-bearing -->
## Conventions

- A tool = one `registerTool` call whose handler is `wrap((p, signal) => jxa(\`…body…\`, p, signal))`; the body reads inputs only from `P` and returns plain JSON.
- Checks and post-processing that need no osascript/EventKit (e.g. the `list_events` range cap, `query` and `limit`) run in Node around `jxa`, so tests can cover them.
- Shared JXA logic goes into `HELPERS`, not into a tool body.
- JXA errors are thrown with an English message; `wrap` turns them into `isError`.
- Every tool body opens the store with `ekStore()` (single access check) and writes only through `ekSave`/`ekRemove`.
- Event-returning tools return `ekToEvent(...)` output so all tools share one event shape; `list_events` projects it to its short form in `shapeEvents` (Node) unless `verbose`.
