#!/usr/bin/env node
// Apple Calendar MCP (local, stdio). Reads and writes the macOS calendar store via EventKit (JXA ObjC bridge, osascript).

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
const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
// Event fields in output order; must match the object toEvent in HELPERS builds (test/tools.test.mjs checks it).
const EVENT_FIELDS = /** @type {const} */ ([
  "uid",
  "title",
  "start",
  "end",
  "allDay",
  "location",
  "notes",
  "calendar",
  "recurring",
]);
// Short form of list_events; README "Tools Reference" › list_events.
const DEFAULT_FIELDS = ["uid", "title", "start", "end", "allDay", "calendar", "recurring", "location"];
const DEFAULT_NOTES_MAX = 300;

// JXA helpers, prepended to every script.
const HELPERS = `
ObjC.import("EventKit");
const EK_EVENT = 0; // EKEntityTypeEvent
const THIS_EVENT = 0, FUTURE_EVENTS = 1; // EKSpan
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
// The event object (README "The event object"); every read path builds it here.
function toEvent(uid, title, start, end, allDay, location, notes, calendar, recurring) {
  return {
    uid: uid, title: title || "", start: fmt(start), end: fmt(end), allDay: !!allDay,
    location: location || "", notes: notes || "", calendar: calendar, recurring: !!recurring
  };
}
const nsDate = d => $.NSDate.dateWithTimeIntervalSince1970(d.getTime() / 1000);
const jsDate = d => new Date(Number(d.timeIntervalSince1970) * 1000);
const bool = x => Number(x) === 1; // bridged BOOL
function ekToEvent(ev) {
  const allDay = bool(ev.allDay), e = jsDate(ev.endDate);
  return toEvent(ObjC.unwrap(ev.calendarItemExternalIdentifier), ObjC.unwrap(ev.title), jsDate(ev.startDate),
    allDay ? dayAfter(e) : e, // EventKit ends all-day events at 23:59:59 of the last day
    allDay, ObjC.unwrap(ev.location), ObjC.unwrap(ev.notes), ObjC.unwrap(ev.calendar.title), bool(ev.hasRecurrenceRules));
}
// Read access for EventKit; asks once while undecided (bounded wait). Write-only access is not enough.
function ekAccess(store) {
  const status = () => Number($.EKEventStore.authorizationStatusForEntityType(EK_EVENT)); // bridged value, not a JS number
  if (status() === 0) { // not determined
    let done = false;
    const cb = () => { done = true; };
    if (store.respondsToSelector("requestFullAccessToEventsWithCompletion:")) store.requestFullAccessToEventsWithCompletion(cb);
    else store.requestAccessToEntityTypeCompletion(EK_EVENT, cb);
    const until = Date.now() + 5000;
    while (!done && Date.now() < until) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  }
  return status() === 3; // full access
}
// Every tool goes through this store; without full access it fails with the README "7. Allow calendar access" path.
function ekStore() {
  const store = $.EKEventStore.alloc.init;
  if (!ekAccess(store))
    throw new Error('No full Calendars access. Grant it in System Settings › Privacy & Security › Calendars to the app that starts this server (full access, not "Add Events Only"), then restart that app.');
  return store;
}
const ekCals = store => store.calendarsForEntityType(EK_EVENT).js;
function findCal(store, name) {
  const c = ekCals(store).find(x => ObjC.unwrap(x.title) === name); // first match wins
  if (!c) throw new Error("Calendar not found: " + name);
  return c;
}
// uid = calendarItemExternalIdentifier, as in ekToEvent; a series resolves to its earliest item, the series start.
function findEvent(store, uid) {
  const evs = store.calendarItemsWithExternalIdentifier(uid).js.filter(x => bool(x.isKindOfClass($.EKEvent)));
  if (!evs.length) throw new Error("Event not found: " + uid);
  return evs.reduce((a, b) => (jsDate(b.startDate) < jsDate(a.startDate) ? b : a));
}
// Commits a save or remove; a refusal (read-only calendar, end before start) carries EventKit's reason.
function ekCommit(write) {
  const err = $();
  if (!bool(write(err)))
    throw new Error("Calendar refused the change: " + (err.isNil() ? "no reason given." : ObjC.unwrap(err.localizedDescription)));
}
const ekSave = (store, ev, span) => ekCommit(err => store.saveEventSpanCommitError(ev, span, true, err));
const ekRemove = (store, ev, span) => ekCommit(err => store.removeEventSpanCommitError(ev, span, true, err));
// Events in [start, end) of the named calendars (all without names); EventKit expands recurring events into occurrences.
function ekEvents(start, end, names) {
  const store = ekStore();
  // The predicate takes an NSArray, so not ekCals (a JS array).
  const cals = names && names.length
    ? $.NSArray.arrayWithArray(names.map(n => findCal(store, n)))
    : store.calendarsForEntityType(EK_EVENT);
  const s = parse(start), e = parse(end);
  const pred = store.predicateForEventsWithStartDateEndDateCalendars(nsDate(s), nsDate(e), cals);
  // Overlap test with an exclusive end.
  return store.eventsMatchingPredicate(pred).js
    .filter(ev => jsDate(ev.startDate) < e && jsDate(ev.endDate) > s)
    .map(ekToEvent);
}
// The occurrence of uid that starts exactly at occurrence; a single event fails with notRecurring.
function findOccurrence(store, uid, occurrence, notRecurring) {
  const at = parse(occurrence);
  const pred = store.predicateForEventsWithStartDateEndDateCalendars(nsDate(at), nsDate(new Date(at.getTime() + 60000)),
    store.calendarsForEntityType(EK_EVENT));
  const ev = store.eventsMatchingPredicate(pred).js.find(x =>
    ObjC.unwrap(x.calendarItemExternalIdentifier) === uid && jsDate(x.startDate).getTime() === at.getTime());
  if (!ev) throw new Error("Occurrence not found: " + uid + " at " + occurrence);
  if (!bool(ev.hasRecurrenceRules)) throw new Error(notRecurring);
  return ev;
}
// Deletes exactly one occurrence of a recurring event (EKSpanThisEvent); returns it as it was.
function ekDeleteOccurrence(store, uid, occurrence) {
  const ev = findOccurrence(store, uid, occurrence, "Not a recurring event: delete it without occurrence.");
  const d = ekToEvent(ev);
  ekRemove(store, ev, THIS_EVENT);
  return d;
}
// Input end of an all-day event = last day; EventKit takes that day's midnight and stores 23:59:59.
function setRange(ev, start, end) {
  const oldS = jsDate(ev.startDate), oldE = jsDate(ev.endDate);
  const s = start != null ? parse(start) : oldS;
  let e;
  if (end != null) e = parse(end);
  else if (start == null) e = oldE;
  else if (bool(ev.allDay)) e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + calDays(oldS, oldE)); // DST-safe
  else e = new Date(s.getTime() + (oldE - oldS));
  ev.startDate = nsDate(s);
  ev.endDate = nsDate(e);
}
// Calendar days from a's day to b's day; rounding absorbs a 23- or 25-hour DST day.
function calDays(a, b) {
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(b) - day(a)) / 86400000);
}
// Span for update_event: a series changes as a whole from its start and cannot be moved.
function updateSpan(ev, moving) {
  if (!bool(ev.hasRecurrenceRules)) return THIS_EVENT;
  if (moving) throw new Error("Recurring event: start/end would move the whole series. Change the time in Calendar.app.");
  // A detached item saved with FUTURE_EVENTS would split the series instead of changing it.
  if (bool(ev.isDetached)) throw new Error("Recurring event: cannot address the whole series. Change it in Calendar.app.");
  return FUTURE_EVENTS;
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
 * @param {{ pretty?: (args: any) => boolean }} [opts] indented JSON per call (default: always)
 * @returns {(args: any, extra: { signal: AbortSignal }) => Promise<import("@modelcontextprotocol/sdk/types.js").CallToolResult>}
 */
const wrap =
  (fn, { pretty = () => true } = {}) =>
  async (args, extra) => {
    try {
      const result = await fn(args, extra.signal);
      return { content: [{ type: "text", text: JSON.stringify(result, null, pretty(args) ? 2 : undefined) }] };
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

/**
 * The event object (README "The event object"); `count` only from list_events with collapseRecurring.
 * @typedef {{ uid: string, title: string, start: string, end: string, allDay: boolean, location: string,
 *   notes: string, calendar: string, recurring: boolean, count?: number }} CalEvent
 */

/**
 * Rejects list_events parameter combinations that would otherwise be ignored silently.
 * @param {any} p list_events arguments
 */
function checkListArgs(p) {
  if (p.verbose && (p.fields || p.includeNotes != null || p.notesMaxChars != null || p.collapseRecurring != null))
    throw new Error(
      "verbose returns the full event objects: do not combine it with fields, includeNotes, notesMaxChars or collapseRecurring.",
    );
  if (p.calendar != null && p.calendars) throw new Error("Pass either calendar or calendars, not both.");
  if (p.notesMaxChars != null && !p.includeNotes && !p.fields?.includes("notes"))
    throw new Error("notesMaxChars needs includeNotes or notes in fields.");
}

/**
 * One entry per recurring series (uid and calendar) at its first occurrence, with `count` occurrences.
 * @param {CalEvent[]} events sorted by start
 * @returns {CalEvent[]}
 */
function collapseSeries(events) {
  /** @type {Map<string, CalEvent & { count: number }>} */
  const first = new Map();
  /** @type {CalEvent[]} */
  const out = [];
  for (const e of events) {
    if (!e.recurring) {
      out.push(e);
      continue;
    }
    const key = `${e.uid}\n${e.calendar}`; // the same uid can exist in two accounts (README "Known Limitations")
    const f = first.get(key);
    if (f) f.count += 1;
    else {
      const c = { ...e, count: 1 };
      first.set(key, c);
      out.push(c);
    }
  }
  return out;
}

/**
 * Short form of one event: only `keys`, notes cut to `max`, empty or false values left out unless `named`.
 * @param {CalEvent} e
 * @param {{ keys: Set<string>, named: Set<string>, max: number }} form
 */
function shortEvent(e, { keys, named, max }) {
  /** @type {Record<string, unknown>} */
  const r = {};
  for (const k of EVENT_FIELDS) {
    const v = k === "notes" ? e.notes.slice(0, max) : e[k];
    if (keys.has(k) && (named.has(k) || (v !== "" && v !== false))) r[k] = v; // missing = empty or false
  }
  if ("notes" in r && e.notes.length > max) r.notesTruncated = true;
  if (e.count != null) r.count = e.count;
  return r;
}

/**
 * list_events after EventKit: excludeCalendars, query, collapseRecurring, limit, then the short form unless verbose
 * (README "Tools Reference" › list_events).
 * @param {CalEvent[]} found events sorted by start
 * @param {any} p list_events arguments
 */
function shapeEvents(found, p) {
  const exclude = new Set(p.excludeCalendars ?? []);
  const q = p.query?.toLowerCase();
  const kept = found.filter((e) => !exclude.has(e.calendar) && (!q || e.title.toLowerCase().includes(q)));
  const all = p.collapseRecurring ? collapseSeries(kept) : kept;
  const limit = p.limit ?? DEFAULT_LIMIT;
  const page = all.slice(0, limit);
  const form = {
    keys: new Set([...(p.fields ?? DEFAULT_FIELDS), "uid", ...(p.includeNotes ? ["notes"] : [])]),
    named: new Set(/** @type {string[]} */ (p.fields ?? [])),
    max: p.notesMaxChars ?? DEFAULT_NOTES_MAX,
  };
  const events = p.verbose ? page : page.map((e) => shortEvent(e, form));
  if (all.length <= limit) return { events, truncated: false };
  const note = `Showing the first ${limit} of ${all.length} events. Narrow the range, pass calendar or query, or raise limit (max ${MAX_LIMIT}).`;
  return { events, truncated: true, note };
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
    jxa(
      `return ekCals(ekStore()).map(c => ({ name: ObjC.unwrap(c.title), writable: bool(c.allowsContentModifications) }));`,
      {},
      signal,
    ),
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
      `Short form by default: fields ${DEFAULT_FIELDS.join(", ")}; empty and false fields are left out; no notes. ` +
      `includeNotes=true or notes in fields adds notes, cut to notesMaxChars (default ${DEFAULT_NOTES_MAX}) with notesTruncated=true. ` +
      "verbose=true returns the full event objects (all fields, full notes). " +
      "query keeps only events whose title contains it (case-insensitive). " +
      "Recurring events appear once per occurrence (recurring=true); occurrences share the series uid. " +
      "collapseRecurring=true lists each series once, at its first occurrence in the range, with count. " +
      "Query only the range you need. Use query when the topic is known. Use get_event for details.",
    inputSchema: z.strictObject({
      start: DATE,
      end: DATE,
      calendar: z.string().optional().describe("Calendar name, otherwise all"),
      calendars: z.array(z.string().min(1)).min(1).optional().describe("Only these calendars (names)"),
      excludeCalendars: z.array(z.string().min(1)).min(1).optional().describe("Leave out these calendars (names)"),
      query: z.string().min(1).optional().describe("Text the title must contain (case-insensitive)"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_LIMIT)
        .optional()
        .describe(`Maximum number of events returned (default ${DEFAULT_LIMIT})`),
      fields: z
        .array(z.enum(EVENT_FIELDS))
        .min(1)
        .optional()
        .describe("Fields per event (uid is always included); named fields stay even when empty"),
      includeNotes: z.boolean().optional().describe("Add notes, cut to notesMaxChars"),
      notesMaxChars: z
        .number()
        .int()
        .min(1)
        .max(100_000)
        .optional()
        .describe(`Maximum notes length (default ${DEFAULT_NOTES_MAX})`),
      collapseRecurring: z.boolean().optional().describe("One entry per series with count (default false)"),
      verbose: z
        .boolean()
        .optional()
        .describe("All fields, full notes, every occurrence; not with fields/notes/collapse options"),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  wrap(
    async (p, signal) => {
      if (spanDays(p.start, p.end) > MAX_RANGE_DAYS)
        throw new Error(`Range too long: at most ${MAX_RANGE_DAYS} days per call. Split the query.`);
      checkListArgs(p);
      const include = p.calendar != null ? [p.calendar] : p.calendars;
      /** @type {{ events: CalEvent[] }} */
      const { events: found } = await jxa(
        `
        const out = ekEvents(P.start, P.end, P.include);
        out.sort((a, b) => a.start.localeCompare(b.start));
        return { events: out };
        `,
        { start: p.start, end: p.end, include },
        signal,
      );
      return shapeEvents(found, p);
    },
    { pretty: (p) => !!p.verbose },
  ),
);

server.registerTool(
  "get_event",
  {
    title: "Get event",
    description:
      "Returns one event in full, including notes that list_events leaves out or cuts. uid from list_events. " +
      "For a recurring event the series is returned; pass occurrence = the start of one occurrence (from list_events) " +
      "to get that occurrence, e.g. when it was changed on its own.",
    inputSchema: z.strictObject({
      uid: z.string(),
      occurrence: DATE.optional().describe("Start of one occurrence (from list_events); recurring events only"),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  wrap((p, signal) =>
    jxa(
      `
      const store = ekStore();
      if (P.occurrence == null) return ekToEvent(findEvent(store, P.uid));
      return ekToEvent(findOccurrence(store, P.uid, P.occurrence, "Not a recurring event: call get_event without occurrence."));
      `,
      p,
      signal,
    ),
  ),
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
      const store = ekStore();
      const allDay = !!P.allDay;
      const s = parse(P.start);
      let e;
      if (allDay) e = P.end ? parse(P.end) : s; // last day, see setRange
      else e = P.end ? parse(P.end) : new Date(s.getTime() + 3600000);
      const ev = $.EKEvent.eventWithEventStore(store);
      ev.calendar = findCal(store, P.calendar);
      ev.title = P.title;
      ev.allDay = allDay;
      ev.startDate = nsDate(s);
      ev.endDate = nsDate(e);
      ev.location = P.location || "";
      ev.notes = P.notes || "";
      ekSave(store, ev, THIS_EVENT);
      // Saved separately so a refused alert leaves the event in place.
      let warning;
      if (P.alarmMinutes != null) {
        try {
          ev.addAlarm($.EKAlarm.alarmWithRelativeOffset(-60 * P.alarmMinutes));
          ekSave(store, ev, THIS_EVENT);
        } catch (x) { warning = "Alarm not set: " + x.message; }
      }
      const r = ekToEvent(ev);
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
      "For all-day events end = last day inclusive. Only start given: the event moves and keeps its duration. " +
      "For recurring=true, title/location/notes change the whole series and start/end are rejected.",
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
      const store = ekStore();
      const ev = findEvent(store, P.uid);
      const moving = P.start != null || P.end != null;
      const span = updateSpan(ev, moving);
      if (P.title != null) ev.title = P.title;
      if (P.location != null) ev.location = P.location;
      if (P.notes != null) ev.notes = P.notes;
      if (moving) setRange(ev, P.start, P.end);
      ekSave(store, ev, span);
      return ekToEvent(ev);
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
    description:
      "Deletes an event by uid. Ask the user to confirm first. A recurring event (recurring=true) is rejected without " +
      "occurrence: ask the user whether to delete only that occurrence, then pass occurrence = its start from list_events " +
      "(without collapseRecurring, which shows only the first occurrence). " +
      "A whole series cannot be deleted with this tool.",
    inputSchema: z.strictObject({
      uid: z.string(),
      occurrence: DATE.optional().describe(
        "Start of the single occurrence to delete (from list_events without collapseRecurring); recurring events only",
      ),
    }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  wrap((p, signal) =>
    jxa(
      `
      const store = ekStore();
      if (P.occurrence != null) return { deleted: ekDeleteOccurrence(store, P.uid, P.occurrence) };
      const ev = findEvent(store, P.uid);
      const d = ekToEvent(ev);
      if (d.recurring)
        throw new Error("Recurring event: ask the user whether to delete only one occurrence, then pass occurrence. A whole series can only be deleted in Calendar.app.");
      ekRemove(store, ev, THIS_EVENT);
      return { deleted: d };
      `,
      p,
      signal,
    ),
  ),
);

await server.connect(new StdioServerTransport());
