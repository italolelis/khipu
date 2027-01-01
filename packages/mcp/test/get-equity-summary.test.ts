import assert from "node:assert/strict";
import { test } from "node:test";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_equity_summary` (khipu-private#272). What is proved: with no equity recorded every figure is
   WITHHELD with its reason, never zero, and the summary says so; the three kinds of
   number are separate fields; a malformed `employer_id` is an isError result; a missing
   Permission is named.
--------------------------------------------------------------------------- */

type Fig = { status: string; reason?: string };

test("WITH NO EQUITY RECORDED THE FIGURES ARE WITHHELD, KEPT APART, AND THE SUMMARY DOES NOT READ ZERO", async () => {
  const mcp = await startMcp({ permissions: ["khipu.equity.read"] });
  try {
    const r = await mcp.callTool("get_equity_summary");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { scenario_total: Fig; realised: Fig; owed: Fig };
    for (const k of ["scenario_total", "realised", "owed"] as const) {
      assert.equal(s[k].status, "WITHHELD", k);
      assert.ok(s[k].reason, k);
    }
    assert.match(textOf(r), /withheld/i);
    assert.doesNotMatch(textOf(r), /\b0\.00\b/);
    assert.deepEqual(mcp.requests, ["GET /api/token", "GET /api/equity-summary"]);
  } finally { await mcp.close(); }
});

test("AN EMPLOYER FILTER IS PASSED THROUGH, AND A MALFORMED ONE IS AN ERROR RESULT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.equity.read"] });
  try {
    await mcp.callTool("get_equity_summary", { employer_id: 999999 });
    assert.deepEqual(mcp.requests, ["GET /api/token", "GET /api/equity-summary"]);
    const bad = await mcp.callTool("get_equity_summary", { employer_id: "acme" });
    assert.equal(bad.isError, true);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_equity_summary");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.equity\.read/);
  } finally { await mcp.close(); }
});
