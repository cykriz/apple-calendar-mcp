#!/usr/bin/env node
// Apple Calendar MCP (local, stdio). Drives Calendar.app via JXA (osascript).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import pkg from "./package.json" with { type: "json" };

const exec = promisify(execFile);

// Limits per osascript call; README "How It Works" states them once.
const TIMEOUT_S = 60;
const MAX_BUFFER_MB = 10;

// list_events bounds; README "Tools Reference" › list_events.
const MAX_RANGE_DAYS = 31;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

// JXA helpers, prepended to every script.
const HELPERS = `
const Cal = Application("Calendar");
function parse(s) {
  const m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]); // date without time = local midnight
  return new Date(s); // "2026-11-08T10:00" is read as local time
}
function dayAfter(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); }
function fmt(d) {
  const p = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
}
function findCal(name) {
  const c = Cal.calendars.whose({ name: name })();
  if (!c.length) throw new Error("Calendar not found: " + name);
  return c[0];
}
function findEvent(uid) {
  for (const c of Cal.calendars()) {
    const r = c.events.whose({ uid: uid })();
    if (r.length) return { ev: r[0], cal: c };
  }
  throw new Error("Event not found: " + uid);
}
function describe(ev, calName) {
  return {
    uid: ev.uid(), title: ev.summary(),
    start: fmt(ev.startDate()), end: fmt(ev.endDate()),
    allDay: ev.alldayEvent(),
    location: ev.location() || "", notes: ev.description() || "",
    calendar: calName
  };
}
function setRange(ev, start, end) {
  const allDay = ev.alldayEvent();
  const oldS = ev.startDate(), oldE = ev.endDate();
  const s = start != null ? parse(start) : oldS;
  let e;
  if (end != null) e = allDay ? dayAfter(parse(end)) : parse(end);
  else e = start != null ? new Date(s.getTime() + (oldE - oldS)) : oldE;
  // Moving past the old end: set the end first so the event never has end < start.
  if (s > oldE) { ev.endDate = e; ev.startDate = s; }
  else { ev.startDate = s; ev.endDate = e; }
}
`;

/**
 * Short, actionable text for a failed osascript run; never includes the command line (it contains the script and `P`).
 * @param {any} e error from execFile
 * @returns {string}
 */
function osascriptError(e) {
  if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return `osascript output exceeded ${MAX_BUFFER_MB} MB. Narrow the range or pass calendar.`;
  if (e.killed) return `osascript timed out after ${TIMEOUT_S} s. Narrow the range or pass calendar.`;
  if (e.signal) return `osascript was stopped (${e.signal}).`;
  const stderr = String(e.stderr ?? "").trim();
  if (stderr) return stderr;
  // A string code (e.g. ENOENT: osascript missing) is not an exit code; its message holds no script.
  return typeof e.code === "number" ? `osascript failed with exit code ${e.code}.` : String(e.message);
}

/**
 * Runs a JXA body with HELPERS prepended; params are embedded as JSON constant `P`.
 * @param {string} body
 * @param {object} [params]
 * @param {AbortSignal} [signal] stops osascript when the request is cancelled
 */
async function jxa(body, params = {}, signal) {
  const script =
    HELPERS +
    `\nconst P = ${JSON.stringify(params)};\n` +
    `function run() { return JSON.stringify((function () { ${body} })()); }`;
  let stdout;
  try {
    ({ stdout } = await exec("osascript", ["-l", "JavaScript", "-e", script], {
      maxBuffer: MAX_BUFFER_MB * 1024 * 1024,
      timeout: TIMEOUT_S * 1000,
      signal,
    }));
  } catch (e) {
    throw new Error(osascriptError(e));
  }
  return JSON.parse(stdout.trim());
}

/**
 * Turns a tool function into an MCP handler: result as JSON text, any error as `isError` result.
 * @param {(args: any, signal: AbortSignal) => Promise<unknown>} fn
 * @returns {(args: any, extra: { signal: AbortSignal }) => Promise<import("@modelcontextprotocol/sdk/types.js").CallToolResult>}
 */
const wrap = (fn) => async (args, extra) => {
  try {
    const result = await fn(args, extra.signal);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (/** @type {any} */ e) {
    return { isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] };
  }
};

/**
 * Days between two date strings (README Date Rules formats), read as UTC so DST cannot shift the span.
 * @param {string} start
 * @param {string} end
 */
function spanDays(start, end) {
  /** @param {string} s */
  const utc = (s) => Date.parse(s.length === 10 ? `${s}T00:00Z` : `${s}Z`);
  return (utc(end) - utc(start)) / 86_400_000;
}

const DATE = z
  .string()
  .regex(
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T([01]\d|2[0-3]):[0-5]\d)?$/,
    "Expected YYYY-MM-DD or YYYY-MM-DDTHH:MM",
  )
  // The regex allows day 31 in every month; JXA would roll a date-only value over and turn a timed one into Invalid Date.
  .refine(
    (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))).getUTCDate() === +s.slice(8, 10),
    {
      message: "No such day in that month",
    },
  );

const server = new McpServer({ name: "apple-calendar", version: pkg.version });

server.registerTool(
  "list_calendars",
  {
    title: "List calendars",
    description:
      "Lists all calendars in Apple Calendar (name, writable). Call before create_event to pick the target calendar.",
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  wrap((_p, signal) =>
    jxa(`return Cal.calendars().map(c => ({ name: c.name(), writable: c.writable() }));`, {}, signal),
  ),
);

server.registerTool(
  "list_events",
  {
    title: "List events",
    description:
      `Lists events in a time range. start/end as 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' (local time). end is exclusive. ` +
      `The range may span at most ${MAX_RANGE_DAYS} days. Returns { events, truncated }: at most limit events ` +
      `(default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}) sorted by start, plus a note when more exist. ` +
      "Recurring events appear only as the series original.",
    inputSchema: z.strictObject({
      start: DATE,
      end: DATE,
      calendar: z.string().optional().describe("Calendar name, otherwise all"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_LIMIT)
        .optional()
        .describe(`Maximum number of events returned (default ${DEFAULT_LIMIT})`),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  wrap(async (p, signal) => {
    if (spanDays(p.start, p.end) > MAX_RANGE_DAYS)
      throw new Error(`Range too long: at most ${MAX_RANGE_DAYS} days per call. Split the query.`);
    /** @type {unknown[]} */
    const all = await jxa(
      `
      const s = parse(P.start), e = parse(P.end);
      const cals = P.calendar ? [findCal(P.calendar)] : Cal.calendars();
      const out = [];
      for (const c of cals) {
        const evs = c.events.whose({ _and: [
          { startDate: { _lessThan: e } },
          { endDate: { _greaterThan: s } }
        ] })();
        for (const ev of evs) out.push(describe(ev, c.name()));
      }
      out.sort((a, b) => a.start.localeCompare(b.start));
      return out;
      `,
      p,
      signal,
    );
    const limit = p.limit ?? DEFAULT_LIMIT;
    const events = all.slice(0, limit);
    if (all.length <= limit) return { events, truncated: false };
    const note = `Showing the first ${limit} of ${all.length} events. Narrow the range, pass calendar or raise limit (max ${MAX_LIMIT}).`;
    return { events, truncated: true, note };
  }),
);

server.registerTool(
  "create_event",
  {
    title: "Create event",
    description:
      "Creates an event. All-day: allDay=true, start='YYYY-MM-DD', end (optional) = last day inclusive. Otherwise start/end as 'YYYY-MM-DDTHH:MM' (local time; end default: +1h). " +
      "If the alert cannot be set, the event is still created and the result carries a 'warning' field.",
    inputSchema: z.strictObject({
      title: z.string(),
      start: DATE,
      end: DATE.optional(),
      allDay: z.boolean().optional(),
      calendar: z.string().describe("Name of the target calendar (see list_calendars)"),
      location: z.string().optional(),
      notes: z.string().optional(),
      alarmMinutes: z
        .number()
        .int()
        .min(0)
        .max(10080)
        .optional()
        .describe("Alert X minutes before, integer 0-10080 (one week)"),
    }),
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  wrap((p, signal) =>
    jxa(
      `
      const cal = findCal(P.calendar);
      const allDay = !!P.allDay;
      const s = parse(P.start);
      let e;
      if (allDay) e = dayAfter(P.end ? parse(P.end) : s);
      else e = P.end ? parse(P.end) : new Date(s.getTime() + 3600000);
      const ev = Cal.Event({
        summary: P.title, startDate: s, endDate: e, alldayEvent: allDay,
        location: P.location || "", description: P.notes || ""
      });
      cal.events.push(ev);
      let warning;
      if (P.alarmMinutes != null) {
        try { ev.displayAlarms.push(Cal.DisplayAlarm({ triggerInterval: -P.alarmMinutes })); }
        catch (x) { warning = "Alarm not set: " + x.message; }
      }
      const r = describe(ev, cal.name());
      if (warning) r.warning = warning;
      return r;
      `,
      p,
      signal,
    ),
  ),
);

server.registerTool(
  "update_event",
  {
    title: "Update event",
    description:
      "Updates an event by uid (from list_events). Only the given fields are changed. start/end as 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' (local time). " +
      "For all-day events end = last day inclusive. Only start given: the event moves and keeps its duration.",
    inputSchema: z.strictObject({
      uid: z.string(),
      title: z.string().optional(),
      start: DATE.optional(),
      end: DATE.optional(),
      location: z.string().optional(),
      notes: z.string().optional(),
    }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  wrap((p, signal) =>
    jxa(
      `
      const { ev, cal } = findEvent(P.uid);
      if (P.title != null) ev.summary = P.title;
      if (P.location != null) ev.location = P.location;
      if (P.notes != null) ev.description = P.notes;
      if (P.start != null || P.end != null) setRange(ev, P.start, P.end);
      return describe(ev, cal.name());
      `,
      p,
      signal,
    ),
  ),
);

server.registerTool(
  "delete_event",
  {
    title: "Delete event",
    description: "Deletes an event by uid. Ask the user to confirm first.",
    inputSchema: z.strictObject({ uid: z.string() }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  wrap((p, signal) =>
    jxa(
      `
      const { ev, cal } = findEvent(P.uid);
      const d = describe(ev, cal.name());
      Cal.delete(ev);
      return { deleted: d };
      `,
      p,
      signal,
    ),
  ),
);

await server.connect(new StdioServerTransport());
