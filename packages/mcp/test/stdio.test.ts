import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { textOf } from "./harness";

/* ---------------------------------------------------------------------------
   THE REAL PROCESS, OVER REAL STDIO (khipu-private#269). The in-process tests prove the tools; this
   proves `main.ts` serves them: it spawns the entry point, speaks the protocol to it
   through the SDK's stdio client, and checks the one behaviour the harness cannot reach.
   Started with NO environment, the server must still come up, list its tools and answer
   a call with an `isError` result naming what is missing. A server that exits on a
   missing variable shows an owner "connection closed" and nothing else.

   `tsx` runs the source directly so the test needs no build. The environment is built
   from scratch (never `process.env`), so a developer's own KHIPU_TOKEN cannot reach a
   server this test starts.
--------------------------------------------------------------------------- */

test("THE STDIO SERVER STARTS WITHOUT CONFIGURATION AND ANSWERS WITH AN ERROR RESULT, NOT A CRASH", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", join(process.cwd(), "packages", "mcp", "src", "main.ts")],
    env: { PATH: process.env.PATH ?? "" },
    stderr: "pipe",
  });
  const client = new Client({ name: "khipu-mcp-stdio-test", version: "0.0.0" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    /* INCLUDES, NOT EQUALS: pinning the whole list broke the moment a second tool landed,
       and which tools are listed is the in-process tests' job. This proves the process serves. */
    assert.ok(tools.some((t) => t.name === "get_net_worth"), "get_net_worth is listed");
    const r = await client.callTool({ name: "get_net_worth", arguments: {} });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /KHIPU_URL is not set/);
  } finally {
    await client.close();
  }
});
