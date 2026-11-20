/* ---------------------------------------------------------------------------
   THE SERVER FACTORY. One function builds a fresh `McpServer`, and every transport
   uses it: stdio today (`serveStdio(factory)`), Streamable HTTP later, and the
   in-process tests. The SDK asks for a factory because the 2026-07-28 protocol is
   stateless: nothing here may hold state between requests, so a server is cheap,
   disposable, and carries only its API client. (The one memory is the API client's
   short cache of `GET /token`, which lives in the API client: one client per process
   on stdio, one per request over HTTP, so nothing is shared between tokens.)

   ONLY THE TOOLS THE TOKEN MAY RUN ARE LISTED (khipu-private#270). The factory asks the API who
   the token is (`GET /token`), and registers the tools whose declared Permissions it
   holds, in `TOOLS` order, so `tools/list` is both filtered and deterministic. An
   agent offered a write tool its token cannot run only learns that by being refused.
   Filtering is a courtesy and never the gate: the API checks every call, so a stale
   list (a token narrowed inside the cache window) costs a refusal, not a leak.

   WHEN THE TOKEN CANNOT BE DESCRIBED (no token configured, a bad one, Khipu down) EVERY
   TOOL IS LISTED. Hiding them all would show an owner an empty server and no reason;
   listed, each call answers with the error naming what to fix (KHIPU_TOKEN, KHIPU_URL).

   NO SAMPLING, ROOTS, LOGGING, RESOURCES OR PROMPTS (ADR-0012): the first three are
   deprecated, and tools cover the use cases.
--------------------------------------------------------------------------- */
import { McpServer } from "@modelcontextprotocol/server";
import type { Api } from "./api.js";
import { registerTool, type Permission, type ToolDefinition } from "./tool.js";
import { TOOLS } from "./tools/index.js";

export const SERVER_INFO = { name: "khipu", version: "0.5.0" };

/** Whether a token's list covers `needed`. `khipu.read` covers every `.read`. Mirrors the API's rule. */
export function covers(held: readonly string[], needed: Permission): boolean {
  return held.includes(needed) || (needed.endsWith(".read") && held.includes("khipu.read"));
}

/** The tools a token holding `held` may run: every declared Permission covered, order kept. */
export const toolsFor = (held: readonly string[], tools: readonly ToolDefinition[]): ToolDefinition[] =>
  tools.filter((tool) => tool.permissions.every((p) => covers(held, p)));

/** Which transport serves this server. A tool that reads the HOST's files (`stdioOnly`) is
   registered only on stdio, where the server runs on the owner's own machine; a remote
   HTTP server must not read files from the machine it happens to run on. This filter
   comes first and is independent of Permissions: no token makes a stdio-only tool safe
   to serve over HTTP. */
export type ServerMode = "stdio" | "http";

export async function createServer(
  { api, mode = "stdio", tools = TOOLS }: { api: Api; mode?: ServerMode; tools?: readonly ToolDefinition[] },
): Promise<McpServer> {
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });
  const served = tools.filter((tool) => !tool.stdioOnly || mode === "stdio");
  const caller = await api.caller();
  const visible = caller.ok ? toolsFor(caller.data.permissions, served) : served;
  for (const tool of visible) registerTool(server, tool, api);
  return server;
}
