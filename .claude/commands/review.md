---
description: Blind code review of all uncommitted changes via the review-changes subagent
---

Delegate the review; never review yourself.

1. Call the Agent tool with `subagent_type: review-changes` and the prompt exactly `Review all uncommitted changes` (nothing added). Wait for its result before doing anything else.
2. Only if the call fails because the subagent type is unknown: call the Agent tool with `subagent_type: general-purpose` and the prompt exactly `Read .claude/agents/review-changes.md and follow it exactly. Review all uncommitted changes`.
3. Triage the result per `CLAUDE.md § Review Triage`, then run the gates listed under `GATES:` (`CLAUDE.md § Code Review (automatic)`).
