// Tool calls without Calendar.app: input rejections fail before osascript runs; everything else runs against a stub
// `osascript` placed first on PATH, whose behaviour is chosen by STUB_MODE.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./helpers.mjs";

const STUB = `#!/bin/sh
case "$STUB_MODE" in
  stderr) echo "execution error: Error: Calendar not found: X (-2700)" >&2; exit 1 ;;
  silent) exit 1 ;;
  flood) yes | head -c 11000000 ;;
  kill) kill -KILL $$ ;;
  events) echo '{"events":[{"uid":"a"},{"uid":"b"},{"uid":"c"}]}' ;;
  fallback) echo '{"events":[{"uid":"a"},{"uid":"b"}],"warning":"W"}' ;;
  sleep) echo $$ > "$STUB_PID_FILE"; exec sleep 30 ;;
esac
`;

/** @type {string} */
let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "osascript-stub-"));
  writeFileSync(join(dir, "osascript"), STUB);
  chmodSync(join(dir, "osascript"), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Calls one tool on a fresh server and returns its result.
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @param {string} [mode] STUB_MODE; without it the real osascript stays on PATH
 */
async function call(name, args, mode) {
  const { client } = await connect(mode ? { PATH: `${dir}:${process.env.PATH}`, STUB_MODE: mode } : undefined);
  try {
    return /** @type {any} */ (await client.callTool({ name, arguments: args }));
  } finally {
    await client.close();
  }
}

/** @param {any} result */
const text = (result) => result.content[0].text;

describe("input validation", () => {
  test("rejects a date in another format", async () => {
    const r = await call("create_event", { title: "t", calendar: "c", start: "8.11.2026" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Expected YYYY-MM-DD or YYYY-MM-DDTHH:MM");
  });
  test("rejects an occurrence in another format", async () => {
    const r = await call("delete_event", { uid: "u", occurrence: "26.10.2026" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Expected YYYY-MM-DD or YYYY-MM-DDTHH:MM");
  });
  test("rejects an impossible day", async () => {
    const r = await call("update_event", { uid: "u", start: "2026-02-30T10:00" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("No such day in that month");
  });
  test("rejects unknown keys (strict schema)", async () => {
    const r = await call("list_calendars", { foo: 1 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Input validation error");
  });
  test("rejects a negative alarmMinutes", async () => {
    const r = await call("create_event", { title: "t", calendar: "c", start: "2026-11-08T10:00", alarmMinutes: -5 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("alarmMinutes");
  });
  test("rejects a list_events range over 31 days, accepts exactly 31 across DST", async () => {
    const r = await call("list_events", { start: "2026-10-01", end: "2026-11-02" });
    expect(text(r)).toBe("Range too long: at most 31 days per call. Split the query.");
    const ok = await call("list_events", { start: "2026-10-01", end: "2026-11-01" }, "events");
    expect(ok.isError).toBeUndefined();
  });
});

describe("osascript errors", () => {
  test("passes stderr through", async () => {
    expect(text(await call("list_calendars", {}, "stderr"))).toBe(
      "execution error: Error: Calendar not found: X (-2700)",
    );
  });
  test("names the exit code and never leaks the script", async () => {
    const r = await call("list_events", { start: "2026-11-08", end: "2026-11-09" }, "silent");
    expect(text(r)).toBe("osascript failed with exit code 1.");
  });
  test("maps a maxBuffer overrun", async () => {
    const r = await call("list_calendars", {}, "flood");
    expect(text(r)).toBe("osascript output exceeded 10 MB. Narrow the range or pass calendar.");
  });
  test("maps a signal", async () => {
    expect(text(await call("list_calendars", {}, "kill"))).toBe("osascript was stopped (SIGKILL).");
  });
});

test("list_events truncates to limit with a note", async () => {
  const r = await call("list_events", { start: "2026-11-08", end: "2026-11-09", limit: 2 }, "events");
  expect(JSON.parse(text(r))).toEqual({
    events: [{ uid: "a" }, { uid: "b" }],
    truncated: true,
    note: "Showing the first 2 of 3 events. Narrow the range, pass calendar or raise limit (max 500).",
  });
});

test("list_events keeps the fallback warning next to the truncation note", async () => {
  const r = await call("list_events", { start: "2026-11-08", end: "2026-11-09", limit: 1 }, "fallback");
  expect(JSON.parse(text(r))).toEqual({
    events: [{ uid: "a" }],
    truncated: true,
    note: "Showing the first 1 of 2 events. Narrow the range, pass calendar or raise limit (max 500).",
    warning: "W",
  });
});

test("a cancelled request stops osascript", async () => {
  const pidFile = join(dir, "pid");
  const { client } = await connect({ PATH: `${dir}:${process.env.PATH}`, STUB_MODE: "sleep", STUB_PID_FILE: pidFile });
  try {
    const ac = new AbortController();
    const pending = client.callTool({ name: "list_calendars", arguments: {} }, undefined, { signal: ac.signal });
    pending.catch(() => {});
    /** @type {number | undefined} */
    let pid;
    for (let i = 0; i < 50 && !pid; i++) {
      await Bun.sleep(50);
      pid = Number(readFileSync(pidFile, { encoding: "utf8", flag: "a+" }).trim()) || undefined;
    }
    expect(pid).toBeDefined();
    ac.abort();
    /** @param {number} p */
    const alive = (p) => {
      try {
        process.kill(p, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 40 && alive(/** @type {number} */ (pid)); i++) await Bun.sleep(50);
    expect(alive(/** @type {number} */ (pid))).toBe(false);
  } finally {
    await client.close();
  }
});
