Plan gate: this plan has not been reviewed by the `plan-reviewer` subagent in this round. Before calling ExitPlanMode again:

1. Start the reviewer synchronously: Agent tool, `subagent_type: plan-reviewer`, prompt = the plan file path plus the user's original request verbatim, nothing else (no intent, no summary). If it runs in the background, wait for its completion notification.
2. Verify every finding yourself (`CLAUDE.md § Review Triage`).
3. Incorporate the justified findings into the plan file.
4. Settle decisions that belong to the user with AskUserQuestion.
5. Print a short status in the triage report format (`CLAUDE.md § Review Triage`).
6. Call ExitPlanMode again.
