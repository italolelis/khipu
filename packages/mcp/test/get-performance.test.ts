import assert from "node:assert/strict";
import { test } from "node:test";
import { callApi } from "@/api/__tests__/harness";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_performance` (khipu-private#272). What is proved: with no trade history every return is
   WITHHELD with a reason (never a zero), and the money-weighted return's reason is the
   solver's own, passed through unchanged from the API; the summary says "withheld"
   instead of printing a number; a token without the Permission gets an error naming it.
--------------------------------------------------------------------------- */

type Fig = { status: string; reason?: string; value?: unknown };

test("WITH NO TRADE HISTORY EVERY RETURN IS WITHHELD, THE MWR REASON UNCHANGED FROM THE API", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const direct = await callApi("GET", "/api/performance", { headers: { authorization: `Bearer ${mcp.token}` } });
    const api = direct.body as { mwr: Fig };
    const r = await mcp.callTool("get_performance");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { twr: Fig; mwr: Fig; max_drawdown: Fig };
    for (const k of ["twr", "mwr", "max_drawdown"] as const) {
      assert.equal(s[k].status, "WITHHELD", k);
      assert.ok(s[k].reason && s[k].reason.length > 0, k);
    }
    assert.deepEqual(s.mwr, api.mwr, "the withheld reason is the API's, word for word");
    const text = textOf(r);
    assert.ok(!text.includes("\n"));
    assert.match(text, /withheld/i);
    assert.ok(text.includes(s.mwr.reason!), "the summary carries the reason");
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_performance");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.portfolio\.read/);
  } finally { await mcp.close(); }
});
