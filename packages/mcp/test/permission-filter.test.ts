import assert from "node:assert/strict";
import { test } from "node:test";
import type { Permission as AppPermission } from "@/services/operation";
import { TOOLS } from "../src/tools/index.js";
import { categoriseTransaction } from "../src/tools/categorise-transaction.js";
import { createRule } from "../src/tools/create-rule.js";
import { getNetWorth } from "../src/tools/net-worth.js";
import { listSubscriptions } from "../src/tools/subscriptions.js";
import { whoami } from "../src/tools/whoami.js";
import { startMcp, textOf } from "./harness";

/* ---------------------------------------------------------------------------
   PERMISSION-FILTERED TOOLS AND `whoami` (khipu-private#270). What is proved: the server asks the
   API who the token is and lists only the tools whose declared Permissions it holds
   (`khipu.read` covers reads and never a write); a narrower token sees fewer; the
   order is the order of `TOOLS`, whatever the token; `whoami` reports the token and
   validates against its outputSchema; and a token that cannot be described gets every
   tool, each answering with its own error. The lists use the REAL tools, including the
   two write tools `defineWriteTool` makes.
--------------------------------------------------------------------------- */

const tools = [getNetWorth, listSubscriptions, categoriseTransaction, createRule, whoami];

const namesFor = async (permissions: AppPermission[], served = TOOLS) => {
  const mcp = await startMcp({ permissions, tools: served });
  try { return (await mcp.client.listTools()).tools.map((t) => t.name); } finally { await mcp.close(); }
};
const WRITES = ["categorise_transaction", "create_rule"];

test("A khipu.read TOKEN LISTS NEITHER WRITE TOOL, AND EVERY READ TOOL", async () => {
  const names = await namesFor(["khipu.read"]);
  for (const w of WRITES) assert.ok(!names.includes(w), `${w} is not listed to a read-only token`);
  const reads = TOOLS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
  assert.deepEqual(names, reads, "every read tool, in TOOLS order");
});

test("A TOKEN WITH khipu.rules.write LISTS THE RULE WRITES BUT NOT categorise_transaction", async () => {
  const names = await namesFor(["khipu.rules.write"]);
  assert.deepEqual(names, ["create_rule", "update_rule", "delete_rule", "reapply_rules", "whoami"]);
  assert.deepEqual(
    await namesFor(["khipu.transactions.write"]),
    ["categorise_transaction", "update_transaction", "split_transaction", "whoami", "add_transaction", "delete_transaction"],
  );
});

test("A NARROWER TOKEN SEES FEWER TOOLS", async () => {
  assert.deepEqual(await namesFor(["khipu.subscriptions.read"], tools), ["list_subscriptions", "whoami"]);
  assert.deepEqual(
    await namesFor(["khipu.accounts.read", "khipu.subscriptions.read", "khipu.rules.write"], tools),
    ["get_net_worth", "list_subscriptions", "create_rule", "whoami"],
  );
});

test("THE ORDER IS THE ORDER OF TOOLS, WHATEVER ORDER THE PERMISSIONS ARE GRANTED IN", async () => {
  const a = await namesFor(["khipu.rules.write", "khipu.subscriptions.read", "khipu.accounts.read"], tools);
  const b = await namesFor(["khipu.accounts.read", "khipu.subscriptions.read", "khipu.rules.write"], tools);
  assert.deepEqual(a, b);
  assert.deepEqual(a, tools.map((t) => t.name).filter((n) => n !== "categorise_transaction"));
});

test("EVERY SHIPPED TOOL DECLARES ITS PERMISSIONS, AND EVERY WRITE TOOL NEEDS A .write ONE", () => {
  for (const t of TOOLS) {
    assert.ok(Array.isArray(t.permissions), `${t.name} declares permissions`);
    if (!t.annotations.readOnlyHint) {
      assert.ok(t.permissions.some((p) => p.endsWith(".write")), `${t.name} is a write and names a .write Permission`);
    }
  }
});

test("whoami REPORTS THE TOKEN, SETS ALL FOUR ANNOTATIONS, AND VALIDATES", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read", "khipu.rules.write"] });
  try {
    const listed = (await mcp.client.listTools()).tools.find((t) => t.name === "whoami");
    assert.ok(listed, "whoami is listed to a token that holds no tool Permission");
    assert.deepEqual(listed.annotations, {
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    const r = await mcp.callTool("whoami");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { kind: string; name: string; permissions: string[]; expires_at: string };
    assert.equal(s.kind, "PAT");
    assert.equal(s.name, "mcp-test");
    assert.deepEqual([...s.permissions].sort(), ["khipu.rules.write", "khipu.subscriptions.read"]);
    assert.ok(!Number.isNaN(Date.parse(s.expires_at)));
    assert.ok(!textOf(r).includes(mcp.token), "the secret is never in the text");
    assert.ok(!textOf(r).includes("\n"), "one line");
  } finally { await mcp.close(); }
});

test("THE TOKEN IS DESCRIBED ONCE PER CACHE WINDOW, NOT ONCE PER CALL", async () => {
  const mcp = await startMcp({ permissions: ["khipu.read"] });
  try {
    await mcp.callTool("whoami");
    await mcp.callTool("whoami");
    assert.equal(mcp.requests.filter((r) => r === "GET /api/token").length, 1);
  } finally { await mcp.close(); }
});

test("A stdioOnly TOOL IS LISTED ONLY ON STDIO AND ONLY TO A TOKEN WITH ITS PERMISSION", async () => {
  const listed = async (permissions: AppPermission[], mode: "stdio" | "http") => {
    const mcp = await startMcp({ permissions, mode });
    try { return (await mcp.client.listTools()).tools.map((t) => t.name); } finally { await mcp.close(); }
  };
  assert.ok((await listed(["khipu.imports.write"], "stdio")).includes("import_statement"));
  assert.ok(!(await listed(["khipu.imports.write"], "http")).includes("import_statement"), "HTTP never serves it");
  assert.ok(!(await listed(["khipu.read"], "stdio")).includes("import_statement"), "a read token never sees it");
});

test("A TOKEN THAT CANNOT BE DESCRIBED GETS EVERY TOOL, EACH ANSWERING WITH ITS OWN ERROR", async () => {
  const mcp = await startMcp({ token: "khipu_pat_not-a-real-secret", tools });
  try {
    const names = (await mcp.client.listTools()).tools.map((t) => t.name);
    assert.deepEqual(names, tools.map((t) => t.name));
    const r = await mcp.client.callTool({ name: "whoami", arguments: {} });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /KHIPU_TOKEN/);
  } finally { await mcp.close(); }
});

/* GOALS LEFT CORE (#173), and their four tools with them. A token holding every
   Permission still lists none of them, so an agent is never offered a tool whose
   endpoint no longer exists; `get_signals` stays, as the findings engine does. */
test("THE GOAL TOOLS ARE NOT REGISTERED, AND get_signals STILL IS", async () => {
  const names = await namesFor(["khipu.read", "khipu.accounts.write", "khipu.budgets.write"]);
  for (const gone of ["list_goals", "create_goal", "update_goal", "delete_goal"]) {
    assert.ok(!names.includes(gone), `${gone} is not listed`);
    assert.ok(!TOOLS.some((t) => t.name === gone), `${gone} is not in TOOLS`);
  }
  assert.ok(names.includes("get_signals"));
});

/* TAX LEFT CORE (#177), and `get_tax_pack` with it. `khipu.tax.read` is no Permission
   any more, so a token reading everything is the widest one there is to ask with. */
test("get_tax_pack IS NOT REGISTERED", async () => {
  const names = await namesFor(["khipu.read"]);
  assert.ok(!names.includes("get_tax_pack"), "get_tax_pack is not listed");
  assert.ok(!TOOLS.some((t) => t.name === "get_tax_pack"), "get_tax_pack is not in TOOLS");
});
