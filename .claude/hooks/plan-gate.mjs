#!/usr/bin/env bun
// Plan gate: PreToolUse hook on ExitPlanMode. Denies leaving plan mode until the plan-reviewer
// subagent has reviewed the current plan. Wired in .claude/settings.json; rules in CLAUDE.md.
//
// Decision: deny iff BOTH hold
//   1. no completed plan-reviewer run for this plan since the start of the current round, and
//   2. the plan was never reviewed, or was written/edited after the launch of the last completed review.
// Never returns "allow" (the user's approval dialog must stay). Any error: exit 0, no stdout (fail open).
//
// Round start = last `user` entry whose `origin.kind` is "human" (fallback without `origin`: a non-meta
// user text that is not a <task-notification>). A background subagent's completion notification arrives
// as an `attachment` (queued_command) or a non-human user entry, so it does not move the round start.
//
// Known gap "plan written in round N, user interrupts, ExitPlanMode in round N+1 without a plan change":
// closed by condition 2 comparing against the last completed review instead of the round start.
//
// The transcript format is undocumented (https://code.claude.com/docs/en/sessions) and may change;
// parse failures fail open. Debug: PLAN_GATE_DEBUG=<file> appends each hook payload to <file>.

import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REVIEWER = "plan-reviewer";
const PROTOCOL = join(dirname(fileURLToPath(import.meta.url)), "..", "review", "plan-review-protocol.md");

/** @param {string} p */
const norm = (p) => resolve(p.replace(/^~(?=\/)/, homedir()));

/**
 * Flattens message content to plain text.
 * @param {unknown} content
 * @returns {string}
 */
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text : textOf(c?.content))).join("\n");
}

/**
 * @param {any} e transcript entry
 * @returns {boolean}
 */
function isRoundStart(e) {
  if (e.type !== "user" || e.isMeta) return false;
  if (e.origin) return e.origin.kind === "human";
  const c = e.message?.content;
  if (Array.isArray(c) && c.some((x) => x?.type === "tool_result")) return false;
  return !textOf(c).trimStart().startsWith("<task-notification>");
}

/**
 * Returns the ids of completed background tasks announced in this entry.
 * @param {any} e
 * @returns {string[]}
 */
function completedNotifications(e) {
  const text =
    e.type === "attachment" ? String(e.attachment?.prompt ?? "") : e.type === "user" ? textOf(e.message?.content) : "";
  const ids = [];
  for (const block of text.split("</task-notification>")) {
    const id = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(block)?.[1];
    if (id && /<status>completed<\/status>/.test(block)) ids.push(id);
  }
  return ids;
}

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const AGENT_TOOLS = new Set(["Agent", "Task"]);

/**
 * Whether an Agent/Task tool_use launches the plan-reviewer on this plan.
 * @param {any} c tool_use block
 * @param {string} planFilePath
 */
function isReviewerLaunch(c, planFilePath) {
  const prompt = String(c.input?.prompt ?? "");
  const reviewer = c.input?.subagent_type === REVIEWER || prompt.includes(`.claude/agents/${REVIEWER}.md`);
  return AGENT_TOOLS.has(c.name) && reviewer && prompt.includes(planFilePath);
}

/**
 * Whether a tool_result reports a finished (synchronous, successful) run.
 * @param {any} c tool_result block
 */
function isSyncCompletion(c) {
  return !c.is_error && !/Async agent launched|running in the background/i.test(textOf(c.content));
}

/**
 * @typedef {{kind: "round" | "change" | "launch" | "result" | "done", id?: string, background?: boolean, sync?: boolean}} Fact
 */

/**
 * Facts from one assistant tool_use block.
 * @param {any} c
 * @param {string} planFilePath
 * @returns {Fact[]}
 */
function toolUseFacts(c, planFilePath) {
  /** @type {Fact[]} */
  const out = [];
  const file = c.input?.file_path;
  if (EDIT_TOOLS.has(c.name) && file && norm(file) === norm(planFilePath)) out.push({ kind: "change" });
  if (isReviewerLaunch(c, planFilePath)) {
    out.push({ kind: "launch", id: c.id, background: c.input?.run_in_background === true });
  }
  return out;
}

/**
 * Classifies one transcript entry into the facts the decision needs.
 * @param {any} e
 * @param {string} planFilePath
 * @returns {Fact[]}
 */
function facts(e, planFilePath) {
  /** @type {Fact[]} */
  const out = isRoundStart(e) ? [{ kind: "round" }] : [];
  for (const id of completedNotifications(e)) out.push({ kind: "done", id });
  const content = Array.isArray(e.message?.content) ? e.message.content : [];
  for (const c of content) {
    if (e.type === "assistant" && c?.type === "tool_use") out.push(...toolUseFacts(c, planFilePath));
    if (e.type === "user" && c?.type === "tool_result") {
      out.push({ kind: "result", id: c.tool_use_id, sync: isSyncCompletion(c) });
    }
  }
  return out;
}

/**
 * @typedef {{lastChange: number, lastReviewed: number, completedThisRound: boolean,
 *   launches: Map<string, {index: number, background: boolean}>}} State
 */

/**
 * Advances the state by one fact found at transcript index `i`.
 * @param {State} st
 * @param {Fact} f
 * @param {number} i
 */
function apply(st, f, i) {
  const launch = f.id ? st.launches.get(f.id) : undefined;
  switch (f.kind) {
    case "round":
      st.completedThisRound = false;
      return;
    case "change":
      st.lastChange = i;
      return;
    case "launch":
      if (f.id) st.launches.set(f.id, { index: i, background: f.background === true });
      return;
    case "result":
      if (!f.sync || launch?.background) return;
      break;
  }
  if (!launch) return;
  st.completedThisRound = true;
  st.lastReviewed = Math.max(st.lastReviewed, launch.index);
}

/**
 * Pure decision over parsed transcript entries.
 * @param {any[]} entries
 * @param {string} planFilePath
 * @returns {"deny" | "pass"}
 */
export function decide(entries, planFilePath) {
  // lastReviewed = launch index of the latest completed review; completedThisRound resets at each round start.
  /** @type {State} */
  const st = { lastChange: -1, lastReviewed: -1, completedThisRound: false, launches: new Map() };
  entries.forEach((e, i) => {
    for (const f of facts(e, planFilePath)) apply(st, f, i);
  });
  const stale = st.lastReviewed === -1 || st.lastChange > st.lastReviewed;
  return !st.completedThisRound && stale ? "deny" : "pass";
}

/** @param {string} path */
function readTranscript(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function main() {
  try {
    const raw = readFileSync(0, "utf8");
    if (process.env.PLAN_GATE_DEBUG) appendFileSync(process.env.PLAN_GATE_DEBUG, `${raw.trim()}\n`);
    const payload = JSON.parse(raw);
    const planFilePath = payload.tool_input?.planFilePath;
    if (payload.tool_name !== "ExitPlanMode" || !planFilePath || !payload.transcript_path) return;
    if (decide(readTranscript(payload.transcript_path), planFilePath) !== "deny") return;
    const reason = `${readFileSync(PROTOCOL, "utf8").trim()}\n\nPlan file: ${planFilePath}`;
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
  } catch {
    // fail open: no stdout, exit 0
  }
}

if (import.meta.main) main();
