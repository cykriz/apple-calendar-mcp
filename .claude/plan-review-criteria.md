# Plan Review Criteria

Applied by `plan-reviewer`. Rules live in `.claude/review/checks.md` and `.claude/review/duplication-probes.md`; this
file only says how they apply to a plan. Every criterion has an ID; `MODE: full` reports one line per ID.

<!-- load-bearing -->
## Procedure

1. Read the plan file (the given path only) and the original request.
2. Read every repo file the plan names or changes; read `CLAUDE.md`.
3. Load the domain skill: read `.claude/skills/apple-calendar-server/SKILL.md`.
4. Evidence standard: every finding anchors to `<File › Symbol>` (plan section or repo symbol) and states the confidence `certain|likely|guess`. A claim about the repo needs a file you read; a count needs the counted items.

<!-- load-bearing -->
## Generic Quality

- G1 Scope: does the plan solve the original request, and nothing beyond it without a stated reason?
- G2 Assumptions: are uncertain facts marked as assumptions, and none load-bearing without a way to verify?
- G3 Order: can the steps run in the stated order (dependencies before use, gates after the code they check)?
- G4 Edge cases: are the failure modes of the changed behaviour named (dates per `README.md § Date Rules`, not-found, timeout, permissions)?
- G5 Verification: are there concrete commands (`bun run check`, a smoke call, a manual Calendar.app step) with expected results?
- G6 Rollback: can the change be undone (git, reversible config), and is a non-reversible step called out?
- G7 Affected files: are all files to create/change listed?
- G8 Docs: does the plan name the doc updates required by `checks.md § Documentation Sync`, or state that none are needed and why?

<!-- load-bearing -->
## Project Invariants

One line per rule in `CLAUDE.md § Hard Project Rules`; each asks "does the plan keep it?".
- I-R1 … I-R10: rule R1 … R10.
- I-T Tests: a behaviour change to a tool names how it is verified (smoke test, inspector, or the README first-test checklist).

<!-- load-bearing -->
## Duplication & Simplicity

- DS1 Baseline: what is the smallest change that solves the original request? State it with counts (files, functions, lines ±). The plan's size versus the baseline is reported as `BASELINE`.
- DS2 Deletion inventory: apply `checks.md § 2a Structural` S1 to every artifact the plan adds; each gets an `I<n>` line with its named breakage.
- DS3 Simplest way: is there a simpler route anchored in existing code (`<File › Symbol>`)? Reported as `SIMPLICITY`.
- DS4 Structural checks: apply `checks.md § 2a Structural` S2–S8 to the plan's design.
- DS5 Probes: run probes 3 (prior art) and 4 (duplicate rule) of `duplication-probes.md § Probes` against every new helper, file and rule in the plan.
- DS6 Stack rules: does the plan's design conflict with `checks.md § MCP Server Specifics` or `checks.md § JXA Specifics`?

<!-- load-bearing -->
## Plan Severity

- blocking: the plan does not solve the request, violates a hard rule (I-R*), or cannot run in its order.
- high: floors from `checks.md § Severity Floors` that apply to plans (duplicate rule, artifact without breakage, doc made false).
- medium: missing verification command, missing doc update, unmarked assumption that matters.
- low: everything else worth fixing.
- Verdict: `blocked` if any blocking; `revise` if any high or medium; otherwise `approve`. Never `approve` while an `I<n>` lacks a named breakage.

<!-- load-bearing -->
## Not checkable at plan level

- `checks.md § 2b Cognitive` measurements, Biome, `tsc`, test results: need code.
- `checks.md § Correctness & Bugs` B2–B5 and `checks.md § JXA Specifics` J2–J4: need the diff.
- Real Calendar.app behaviour: needs a Mac run (README checklist).
