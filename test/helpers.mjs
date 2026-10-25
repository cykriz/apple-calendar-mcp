// Shared test setup: starts the real server over stdio and connects an SDK client.
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * @param {Record<string, string>} [env] extra environment for the server process (e.g. a stub osascript on PATH)
 * @returns {Promise<{ client: Client, transportErrors: Error[] }>}
 */
export async function connect(env) {
  const client = new Client({ name: "test", version: "0.0.0" });
  /** @type {Error[]} */
  const transportErrors = [];
  client.onerror = (e) => transportErrors.push(e);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "..", "index.mjs")],
      env, // the SDK merges this over its default environment (PATH, HOME, …)
    }),
  );
  return { client, transportErrors };
}
