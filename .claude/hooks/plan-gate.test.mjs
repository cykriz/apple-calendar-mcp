import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide } from "./plan-gate.mjs";

const PLAN = "/Users/u/.claude/plans/p.md";
const ORIGINAL = "Do the thing";

const human = (text = ORIGINAL) => ({ type: "user", origin: { kind: "human" }, message: { content: text } });
const tool = (/** @type {string} */ id, /** @type {string} */ name, /** @type {object} */ input) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (/** @type {string} */ id, text = "ok") => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
});
const writePlan = (id = "w1") => [tool(id, "Write", { file_path: PLAN, content: "# plan" }), result(id)];
const editPlan = (id = "e1") => [tool(id, "Edit", { file_path: PLAN, old_string: "a", new_string: "b" }), result(id)];
const review = (id = "r1", plan = PLAN) => [
  tool(id, "Agent", { subagent_type: "plan-reviewer", prompt: `Plan: ${plan}\nOriginal request:\n${ORIGINAL}` }),
  result(id, "VERDICT: revise"),
];
const notification = (/** @type {string} */ id) =>
  `<task-notification>\n<task-id>x</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`;
const bgReview = (id = "r1") => [
  tool(id, "Agent", { subagent_type: "plan-reviewer", prompt: `Plan: ${PLAN}\n${ORIGINAL}`, run_in_background: true }),
  result(id, "Async agent launched successfully."),
];

describe("decide", () => {
  test("denies a written plan without review", () => {
    expect(decide([human(), ...writePlan()], PLAN)).toBe("deny");
  });

  test("passes the second call after a review (termination)", () => {
    expect(decide([human(), ...writePlan(), ...review()], PLAN)).toBe("pass");
  });

  test("passes when findings were incorporated after the review in the same round", () => {
    expect(decide([human(), ...writePlan(), ...review(), ...editPlan()], PLAN)).toBe("pass");
  });

  test("denies an edit in a later round without a new review", () => {
    expect(decide([human(), ...writePlan(), ...review(), human("change X"), ...editPlan()], PLAN)).toBe("deny");
  });

  test("closes the gap: plan written in round N, interrupted, exited unchanged in round N+1", () => {
    expect(decide([human(), ...writePlan(), human("continue")], PLAN)).toBe("deny");
  });

  test("passes in a later round when the reviewed plan is unchanged", () => {
    expect(decide([human(), ...writePlan(), ...review(), human("go on")], PLAN)).toBe("pass");
  });

  test("a mid-round notification (attachment) does not move the round start", () => {
    const attachment = { type: "attachment", attachment: { type: "queued_command", prompt: notification("other") } };
    expect(decide([human(), ...writePlan(), ...review(), attachment], PLAN)).toBe("pass");
  });

  test("a notification delivered as user text without origin does not start a round", () => {
    const note = { type: "user", message: { content: notification("other") } };
    expect(decide([human(), ...writePlan(), ...review(), note], PLAN)).toBe("pass");
  });

  test("a notification with a non-human origin does not start a round", () => {
    const note = { type: "user", origin: { kind: "task-notification" }, message: { content: notification("other") } };
    expect(decide([human(), ...writePlan(), ...review(), note], PLAN)).toBe("pass");
  });

  test("a background reviewer counts only after its completion notification", () => {
    const pending = [human(), ...writePlan(), ...bgReview()];
    expect(decide(pending, PLAN)).toBe("deny");
    const done = { type: "attachment", attachment: { type: "queued_command", prompt: notification("r1") } };
    expect(decide([...pending, done], PLAN)).toBe("pass");
  });

  test("a reviewer for a different plan path does not count", () => {
    expect(decide([human(), ...writePlan(), ...review("r1", "/tmp/other.md")], PLAN)).toBe("deny");
  });

  test("the general-purpose fallback that reads the agent file counts", () => {
    const fallback = tool("r1", "Agent", {
      subagent_type: "general-purpose",
      prompt: `Read .claude/agents/plan-reviewer.md and follow it.\nPlan: ${PLAN}\n${ORIGINAL}`,
    });
    expect(decide([human(), ...writePlan(), fallback, result("r1")], PLAN)).toBe("pass");
  });

  test("a failed reviewer run does not count", () => {
    const failed = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", is_error: true }] } };
    expect(decide([human(), ...writePlan(), review()[0], failed], PLAN)).toBe("deny");
  });
});

describe("hook process", () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-gate-"));
  const run = (/** @type {string} */ stdin) => {
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "plan-gate.mjs")], { stdin: Buffer.from(stdin) });
    return { code: p.exitCode, out: p.stdout.toString() };
  };
  const payload = (/** @type {object[]} */ entries) => {
    const transcript = join(dir, `t-${Math.random()}.jsonl`);
    writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join("\n"));
    return JSON.stringify({
      tool_name: "ExitPlanMode",
      transcript_path: transcript,
      tool_input: { plan: "# plan", planFilePath: PLAN },
    });
  };

  test("prints a deny with the protocol as reason", () => {
    const { code, out } = run(payload([human(), ...writePlan()]));
    expect(code).toBe(0);
    const decision = JSON.parse(out).hookSpecificOutput;
    expect(decision.permissionDecision).toBe("deny");
    expect(decision.permissionDecisionReason).toContain("Call ExitPlanMode again");
  });

  test("prints nothing after a review (never allow)", () => {
    expect(run(payload([human(), ...writePlan(), ...review()]))).toEqual({ code: 0, out: "" });
  });

  test("fails open on garbage input", () => {
    expect(run("not json")).toEqual({ code: 0, out: "" });
  });

  test("fails open on a missing transcript", () => {
    const p = JSON.stringify({
      tool_name: "ExitPlanMode",
      transcript_path: "/nope",
      tool_input: { planFilePath: PLAN },
    });
    expect(run(p)).toEqual({ code: 0, out: "" });
  });
});
