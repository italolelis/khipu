import assert from "node:assert/strict";
import { test } from "node:test";
import { getNetWorth } from "../src/tools/net-worth.js";
import { startMcp, textOf } from "./harness";

/* ---------------------------------------------------------------------------
   `get_net_worth` through the in-process MCP harness (khipu-private#269). What is proved: the
   tool advertises all four annotations and an outputSchema; a recorded book comes
   back KNOWN with its currency and an empty one WITHHELD with a reason (never a bare
   number or null; the harness walks every result for holes); Problem JSON becomes an
   isError result carrying title, detail and, on a 403, the Permission; and a missing
   or invalid token is an isError result, not a crash. Invented values only.
--------------------------------------------------------------------------- */

type Fig = { status: string; value?: { amount: number; currency: string } | number; reason?: string };

test("THE TOOL SETS ALL FOUR ANNOTATIONS EXPLICITLY AND ADVERTISES AN OUTPUT SCHEMA", async () => {
  const mcp = await startMcp();
  try {
    const { tools } = await mcp.client.listTools();
    const tool = tools.find((t) => t.name === "get_net_worth");
    assert.ok(tool, "get_net_worth is listed");
    assert.deepEqual(tool.annotations, {
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    assert.ok(tool.outputSchema, "has an outputSchema");
    assert.ok(tool.description && tool.description.length > 20);
    // Every tool, not only this one: the defaults (destructive, open world) are unsafe.
    for (const t of tools) {
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        assert.equal(typeof t.annotations?.[hint], "boolean", `${t.name} sets ${hint}`);
      }
      assert.ok(t.outputSchema, `${t.name} has an outputSchema`);
    }
  } finally { await mcp.close(); }
});

test("A RECORDED BOOK IS KNOWN WITH ITS CURRENCY, ONE API CALL, AND A ONE-LINE SUMMARY", async () => {
  const mcp = await startMcp({ permissions: ["khipu.accounts.read"] });
  try {
    const account = await mcp.scope.store.accounts.create({
      sourceKey: `manual-mcp-${mcp.scope.userId}`, name: "Everyday", institution: null, kind: "checking", currency: "EUR",
    });
    await mcp.scope.store.balances.record({ accountId: account.id, date: "2026-01-02", balance: 1234.5 });

    const r = await mcp.callTool("get_net_worth");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { base_currency: string; net: Fig; assets: Fig };
    assert.equal(s.base_currency, "EUR");
    assert.deepEqual(s.net, {
      status: "KNOWN", value: { amount: 1234.5, currency: "EUR" },
      provenance: "DERIVED", derived_from: ["assets", "liabilities"],
    });
    const summary = textOf(r);
    assert.ok(!summary.includes("\n"), "one line");
    assert.match(summary, /1,?234\.50/);
    assert.match(summary, /EUR/);
    // The token is described once to filter the tool list (khipu-private#270), then the one call the tool makes.
    assert.deepEqual(mcp.requests, ["GET /api/token", "GET /api/net-worth"]);
  } finally { await mcp.close(); }
});

test("AN ACCOUNT WITH NO KNOWN BALANCE IS NAMED IN `unvalued` AND IN THE SUMMARY, NOT SUMMED AS ZERO", async () => {
  const mcp = await startMcp({ permissions: ["khipu.accounts.read"] });
  try {
    for (const [name, balance] of [["Known", 50], ["Unknown", null]] as const) {
      const a = await mcp.scope.store.accounts.create({
        sourceKey: `manual-${name}-${mcp.scope.userId}`, name, institution: null, kind: "checking", currency: "EUR",
      });
      if (balance !== null) await mcp.scope.store.balances.record({ accountId: a.id, date: "2026-01-02", balance });
    }
    const r = await mcp.callTool("get_net_worth");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { net: Fig; unvalued: { name: string; reason: string }[] };
    assert.deepEqual(s.net.value, { amount: 50, currency: "EUR" });
    assert.deepEqual(s.unvalued.map((u) => u.name), ["Unknown"]);
    assert.match(textOf(r), /1 account\(s\) not valued/);
  } finally { await mcp.close(); }
});

test("WITH NOTHING RECORDED THE FIGURES ARE WITHHELD AND SAY WHY, AND THE SUMMARY SAYS SO", async () => {
  const mcp = await startMcp();
  try {
    const r = await mcp.callTool("get_net_worth");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { net: Fig };
    assert.equal(s.net.status, "WITHHELD");
    assert.match(s.net.reason ?? "", /nothing is recorded yet/);
    // The summary must not invent a zero for a figure Khipu withheld.
    assert.match(textOf(r), /withheld/i);
    assert.match(textOf(r), /nothing is recorded yet/);
    assert.doesNotMatch(textOf(r), /\b0(\.00)?\b/);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION IS AN ERROR RESULT NAMING THE PROBLEM AND THE PERMISSION", async () => {
  /* The tool is declared to need nothing here, so it is listed to a token that cannot run
     it: this is the API's refusal reaching the model, the gate behind the filtered list. */
  const unfiltered = { ...getNetWorth, permissions: [] };
  const mcp = await startMcp({ permissions: ["khipu.goals.read"], tools: [unfiltered] });
  try {
    const r = await mcp.callTool("get_net_worth");
    assert.equal(r.isError, true);
    const text = textOf(r);
    assert.match(text, /Not permitted/);
    assert.match(text, /khipu\.accounts\.read/);
  } finally { await mcp.close(); }
});

test("AN INVALID TOKEN IS AN ERROR RESULT THAT SAYS SO, NOT A CRASH", async () => {
  const mcp = await startMcp({ token: "khipu_pat_not-a-real-secret" });
  try {
    const r = await mcp.callTool("get_net_worth");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /KHIPU_TOKEN/);
    assert.match(textOf(r), /401|authenticat|token/i);
  } finally { await mcp.close(); }
});

test("A MISSING TOKEN IS AN ERROR RESULT NAMING THE VARIABLE, AND NO REQUEST IS SENT", async () => {
  const mcp = await startMcp({ token: "" });
  try {
    const r = await mcp.callTool("get_net_worth");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /KHIPU_TOKEN is not set/);
    assert.deepEqual(mcp.requests, []);
  } finally { await mcp.close(); }
});
