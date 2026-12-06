// Tool calls without EventKit: input rejections fail before osascript runs; everything else runs against a stub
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
  titled) echo '{"events":[{"uid":"a","title":"Team Sync"},{"uid":"b","title":"lunch"},{"uid":"c","title":"Sync review"}]}' ;;
  noaccess) echo "execution error: Error: Error: $NO_ACCESS (-2700)" >&2; exit 1 ;;
  sleep) echo $$ > "$STUB_PID_FILE"; exec sleep 30 ;;
  fixture) printf '%s' "$FIXTURE" ;;
  capture) printf '%s' "$4" > "$CAPTURE_FILE"; echo '{"events":[]}' ;;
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
 * @param {Record<string, string>} [env] extra env for the stub
 */
async function call(name, args, mode, env = {}) {
  const { client } = await connect(mode ? { PATH: `${dir}:${process.env.PATH}`, STUB_MODE: mode, ...env } : undefined);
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
  test("rejects a list_events range over 366 days, accepts exactly 366 across DST", async () => {
    const r = await call("list_events", { start: "2026-01-01", end: "2027-01-03" });
    expect(text(r)).toBe("Range too long: at most 366 days per call. Split the query.");
    const ok = await call("list_events", { start: "2026-01-01", end: "2027-01-02", verbose: true }, "events");
    expect(ok.isError).toBeUndefined();
  });
  test("rejects an empty query", async () => {
    const r = await call("list_events", { start: "2026-11-08", end: "2026-11-09", query: "" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Input validation error");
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
  test("passes the no-access message through as isError", async () => {
    const msg =
      'No full Calendars access. Grant it in System Settings › Privacy & Security › Calendars to the app that starts this server (full access, not "Add Events Only"), then restart that app.';
    expect(readFileSync(join(import.meta.dir, "../index.mjs"), "utf8")).toContain(msg);
    const r = await call("list_calendars", {}, "noaccess", { NO_ACCESS: msg });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(`execution error: Error: Error: ${msg} (-2700)`);
  });
  test("maps a signal", async () => {
    expect(text(await call("list_calendars", {}, "kill"))).toBe("osascript was stopped (SIGKILL).");
  });
});

test("list_events truncates to limit with a note", async () => {
  const r = await call("list_events", { start: "2026-11-08", end: "2026-11-09", limit: 2, verbose: true }, "events");
  expect(JSON.parse(text(r))).toEqual({
    events: [{ uid: "a" }, { uid: "b" }],
    truncated: true,
    note: "Showing the first 2 of 3 events. Narrow the range, pass calendar or query, or raise limit (max 500).",
  });
});

test("list_events filters by query before truncating", async () => {
  const r = await call(
    "list_events",
    { start: "2026-11-08", end: "2026-11-09", query: "SYNC", limit: 1, verbose: true },
    "titled",
  );
  expect(JSON.parse(text(r))).toEqual({
    events: [{ uid: "a", title: "Team Sync" }],
    truncated: true,
    note: "Showing the first 1 of 2 events. Narrow the range, pass calendar or query, or raise limit (max 500).",
  });
});

/**
 * @param {string} uid
 * @param {string} title
 * @param {string} start
 * @param {string} calendar
 * @param {Partial<Record<string, unknown>>} [extra]
 */
const ev = (uid, title, start, calendar, extra = {}) => ({
  uid,
  title,
  start,
  end: start,
  allDay: false,
  location: "",
  notes: "",
  calendar,
  recurring: false,
  ...extra,
});
const LONG = "x".repeat(400);
// Sorted by start, as ekEvents returns them: a weekly series in Work (3 occurrences), the same uid once in Shared.
const FIXTURE = [
  ev("s", "Standup", "2026-09-01T09:00", "Work", { recurring: true }),
  ev("b", "Dentist", "2026-09-01T14:00", "Home", { location: "Clinic", notes: LONG }),
  ev("s", "Standup", "2026-09-02T09:00", "Work", { recurring: true }),
  ev("s", "Standup", "2026-09-02T10:00", "Shared", { recurring: true }),
  ev("s", "Standup", "2026-09-03T09:00", "Work", { recurring: true }),
  ev("c", "Holiday", "2026-09-04T00:00", "Holidays", { allDay: true, end: "2026-09-05T00:00", notes: "short" }),
];
const RANGE = { start: "2026-09-01", end: "2026-10-01" };

/** @param {Record<string, unknown>} args */
async function list(args) {
  return call("list_events", { ...RANGE, ...args }, "fixture", { FIXTURE: JSON.stringify({ events: FIXTURE }) });
}
/** @param {Record<string, unknown>} args */
const listed = async (args) => JSON.parse(text(await list(args)));

describe("list_events short form", () => {
  test("default: short fields, no notes, empty and false fields left out, unindented JSON", async () => {
    const r = await list({});
    expect(text(r)).not.toContain("\n");
    const { events } = JSON.parse(text(r));
    expect(events[1]).toEqual({
      uid: "b",
      title: "Dentist",
      start: "2026-09-01T14:00",
      end: "2026-09-01T14:00",
      location: "Clinic",
      calendar: "Home",
    });
    expect(events[0]).toEqual({
      uid: "s",
      title: "Standup",
      start: "2026-09-01T09:00",
      end: "2026-09-01T09:00",
      calendar: "Work",
      recurring: true,
    });
    expect(events[5].allDay).toBe(true);
  });
  test("includeNotes cuts long notes to 300 characters and marks them", async () => {
    const { events } = await listed({ includeNotes: true });
    expect(events[1].notes).toBe("x".repeat(300));
    expect(events[1].notesTruncated).toBe(true);
    expect(events[5]).toMatchObject({ notes: "short" });
    expect(events[5].notesTruncated).toBeUndefined();
    expect("notes" in events[0]).toBe(false);
  });
  test("notesMaxChars sets the cut", async () => {
    const { events } = await listed({ includeNotes: true, notesMaxChars: 10 });
    expect(events[1].notes).toBe("x".repeat(10));
  });
  test("fields project in canonical order, keep named empty fields and always include uid", async () => {
    const { events } = await listed({ fields: ["notes", "title", "location"] });
    expect(events[0]).toEqual({ uid: "s", title: "Standup", location: "", notes: "" });
    expect(Object.keys(events[1])).toEqual(["uid", "title", "location", "notes", "notesTruncated"]);
  });
  test("all fields give the keys of the full event object", async () => {
    const fields = ["uid", "title", "start", "end", "allDay", "location", "notes", "calendar", "recurring"];
    const { events } = await listed({ fields });
    const full = (await listed({ verbose: true })).events;
    expect(events[0]).toEqual(full[0]);
  });
  test("EVENT_FIELDS matches the object toEvent builds", () => {
    const src = readFileSync(join(import.meta.dir, "../index.mjs"), "utf8");
    const nodeList = /const EVENT_FIELDS = [^[]*\[([^\]]*)\]/.exec(src)?.[1] ?? "";
    const jxaObject = /function toEvent\([^)]*\) \{\s*return \{([^}]*)\}/.exec(src)?.[1] ?? "";
    const nodeFields = [...nodeList.matchAll(/"(\w+)"/g)].map((m) => m[1]);
    expect(nodeFields).toHaveLength(9);
    expect([...jxaObject.matchAll(/(\w+):/g)].map((m) => m[1])).toEqual(nodeFields);
  });
  test("notesMaxChars without notes is rejected", async () => {
    expect(text(await list({ notesMaxChars: 5 }))).toBe("notesMaxChars needs includeNotes or notes in fields.");
  });
});

describe("list_events filters", () => {
  test("excludeCalendars leaves out those calendars", async () => {
    const { events } = await listed({ excludeCalendars: ["Holidays", "Shared"] });
    expect(events.map((/** @type {any} */ e) => e.calendar)).toEqual(["Work", "Home", "Work", "Work"]);
  });
  test("calendars and calendar reach the script as include", async () => {
    const file = join(dir, "captured");
    for (const [args, include] of [
      [{ calendars: ["Work", "Home"] }, ["Work", "Home"]],
      [{ calendar: "Work" }, ["Work"]],
    ]) {
      await call("list_events", { ...RANGE, ...args }, "capture", { CAPTURE_FILE: file });
      expect(readFileSync(file, "utf8")).toContain(`const P = ${JSON.stringify({ ...RANGE, include })};`);
    }
  });
  test("calendar together with calendars is rejected", async () => {
    expect(text(await list({ calendar: "Work", calendars: ["Home"] }))).toBe(
      "Pass either calendar or calendars, not both.",
    );
  });
});

describe("list_events collapseRecurring", () => {
  test("one entry per series and calendar with count; single events without count", async () => {
    const { events } = await listed({ collapseRecurring: true });
    expect(events.map((/** @type {any} */ e) => [e.uid, e.calendar, e.start, e.count])).toEqual([
      ["s", "Work", "2026-09-01T09:00", 3],
      ["b", "Home", "2026-09-01T14:00", undefined],
      ["s", "Shared", "2026-09-02T10:00", 1],
      ["c", "Holidays", "2026-09-04T00:00", undefined],
    ]);
  });
  test("collapses before limit", async () => {
    const r = await listed({ collapseRecurring: true, limit: 2 });
    expect(r.events).toHaveLength(2);
    expect(r.note).toBe(
      "Showing the first 2 of 4 events. Narrow the range, pass calendar or query, or raise limit (max 500).",
    );
  });
});

describe("list_events verbose", () => {
  test("returns the full event objects, indented, every occurrence", async () => {
    const r = await list({ verbose: true });
    expect(text(r)).toBe(JSON.stringify({ events: FIXTURE, truncated: false }, null, 2));
  });
  test("rejects short-form options", async () => {
    expect(text(await list({ verbose: true, fields: ["title"] }))).toBe(
      "verbose returns the full event objects: do not combine it with fields, includeNotes, notesMaxChars or collapseRecurring.",
    );
  });
});

test("get_event rejects an occurrence in another format", async () => {
  const r = await call("get_event", { uid: "u", occurrence: "1.9.2026" });
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("Expected YYYY-MM-DD or YYYY-MM-DDTHH:MM");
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
