// Smoke test: starts the real server over stdio and lists its tools. Never calls a tool, so osascript and
// EventKit are not touched.
import { expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { connect } from "./helpers.mjs";

test("server starts, lists the six tools and writes only MCP messages to stdout", async () => {
  const { client, transportErrors } = await connect();
  try {
    const { tools } = await client.listTools();
    expect(Object.fromEntries(tools.map((t) => [t.name, t.annotations]))).toEqual({
      list_calendars: { readOnlyHint: true, openWorldHint: false },
      list_events: { readOnlyHint: true, openWorldHint: false },
      get_event: { readOnlyHint: true, openWorldHint: false },
      create_event: { destructiveHint: false, openWorldHint: false },
      update_event: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      delete_event: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    });
    expect(client.getServerVersion()?.version).toBe(pkg.version);
    expect(transportErrors).toEqual([]);
  } finally {
    await client.close();
  }
});
