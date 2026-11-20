#!/usr/bin/env node
/* ---------------------------------------------------------------------------
   THE STDIO ENTRY POINT: `npm run mcp`, or `node packages/mcp/dist/main.js`.

   The client (Claude Desktop, Claude Code) launches this with KHIPU_URL and
   KHIPU_TOKEN in its environment. STDOUT IS THE PROTOCOL: a stray `console.log`
   corrupts the stream, so everything this process says for a human goes to stderr.
   A missing variable does not stop the server: it starts, lists its tools, and each
   call answers with an `isError` result naming the variable, which is what an owner
   sees in the client, where stderr usually is not shown.

   `--http` (or KHIPU_MCP_TRANSPORT=http) serves Streamable HTTP instead (http.ts): the
   token then comes from each request's Authorization header and KHIPU_TOKEN is ignored.
   KHIPU_MCP_HOST/PORT bind it (127.0.0.1:3333); KHIPU_MCP_ALLOWED_HOSTS and
   KHIPU_MCP_ALLOWED_ORIGINS are comma-separated lists for a non-local deployment.
--------------------------------------------------------------------------- */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createApiClient } from "./api.js";
import { createHttpApp, DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, listen } from "./http.js";
import { createServer } from "./server.js";

const list = (value: string | undefined) => value?.split(",").map((v) => v.trim()).filter(Boolean);

if (process.argv.includes("--http") || process.env.KHIPU_MCP_TRANSPORT === "http") {
  if (!process.env.KHIPU_URL) console.error("khipu-mcp: KHIPU_URL is required; tool calls will report it is missing.");
  const host = process.env.KHIPU_MCP_HOST || DEFAULT_HTTP_HOST;
  const port = process.env.KHIPU_MCP_PORT ? Number(process.env.KHIPU_MCP_PORT) : DEFAULT_HTTP_PORT;
  const app = createHttpApp({
    url: process.env.KHIPU_URL,
    allowedHosts: list(process.env.KHIPU_MCP_ALLOWED_HOSTS),
    allowedOrigins: list(process.env.KHIPU_MCP_ALLOWED_ORIGINS),
    onerror: (e) => console.error(`khipu-mcp: ${e.message}`),
  });
  const running = await listen(app, { host, port });
  console.error(`khipu-mcp: Streamable HTTP on http://${host}:${running.port}/mcp`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void running.close().then(() => process.exit(0)));
} else {
  const api = createApiClient({ url: process.env.KHIPU_URL, token: process.env.KHIPU_TOKEN });
  if (!process.env.KHIPU_URL || !process.env.KHIPU_TOKEN) {
    console.error("khipu-mcp: KHIPU_URL and KHIPU_TOKEN are both required; tool calls will report what is missing.");
  }
  serveStdio(async () => createServer({ api, mode: "stdio" }), { onerror: (e) => console.error(`khipu-mcp: ${e.message}`) });
}
