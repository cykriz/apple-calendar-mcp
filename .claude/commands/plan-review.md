---
description: Manual blind plan review; prints one checklist block with a status per criterion
argument-hint: "[plan-path]"
---

Delegate the review; never review yourself.

1. Plan path: `$ARGUMENTS` if given; else the plan file of this session (named in the plan mode instructions); else ask with AskUserQuestion. Never pick another plan.
2. Original request: the user's request that this plan answers, verbatim. If there is none in this conversation, use `(not available)`.
3. Call the Agent tool with `subagent_type: plan-reviewer` and exactly this prompt, nothing else:
   ```
   MODE: full
   Plan: <plan path>
   Original request:
   <original request verbatim>
   ```
   Wait for its result.
4. Output exactly one block and nothing else: the reviewer's answer unchanged, fenced with tildes. Fence length = max(longest run of `~` in the answer + 1, 4).
