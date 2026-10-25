# Duplication Probes

Six probes that must be run actively, not answered from memory. Each finding cites the commands run and the hits
(`file:line`). Severity per `checks.md § Severity Floors`.

<!-- load-bearing -->
## Probes

1. **Extraction, both directions.**
   - Inward: does new code repeat ≥ 3 lines of an existing function/helper? `grep -n "<distinctive line>" -r index.mjs scripts .claude/hooks test`.
   - Outward: does new code inline logic that an existing helper (`HELPERS`, `jxa`, `wrap`) already provides? Read the helper list in `.claude/skills/apple-calendar-server/SKILL.md § Module Inventory` and compare.
2. **Siblings.** For a changed tool/function, read its siblings (the other tools in `index.mjs`, the other checks in the same script). Did the change apply to one sibling something the others need too, or diverge from their shape without reason?
3. **Prior art.** Before accepting a new helper, file, script or rule: `grep -rn "<key term>" --include=*.mjs --include=*.md --include=*.json . | grep -v node_modules`. Does it already exist under another name?
4. **Duplicate rule, across layers.** For every rule-like sentence in the diff (MUST/never/always/only, a threshold, a format): grep its key term in `CLAUDE.md`, `.claude/**`, `README.md`, tool descriptions and code comments. Same rule stated twice (not referenced) → finding.
5. **Comments and counts.** Verify every "same as X", "like Y", "N tools/files/rules", "see Z" in the diff against the referenced place. A wrong count or dangling reference → finding.
6. **Literals.** For each new string/number literal of ≥ 6 chars or a magic number: `grep -rn "<literal>"`. The same literal in ≥ 2 places with the same meaning → extract or reference.
