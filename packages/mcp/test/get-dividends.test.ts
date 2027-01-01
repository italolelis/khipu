import assert from "node:assert/strict";
import { test } from "node:test";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_dividends` (khipu-private#272). What is proved: with nothing received the totals are WITHHELD
   with a reason and the summary does not read zero; a payer's cadence comes through
   once there is a rhythm, and the total is stated.
--------------------------------------------------------------------------- */

type Fig = { status: string; reason?: string; provenance?: string; value?: { amount: number; currency: string } };

test("WITH NOTHING RECEIVED THE TOTALS ARE WITHHELD, AND THE SUMMARY DOES NOT READ ZERO", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const r = await mcp.callTool("get_dividends");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { total_received: Fig };
    assert.equal(s.total_received.status, "WITHHELD");
    assert.match(s.total_received.reason!, /no dividend or distribution is recorded yet/);
    assert.match(textOf(r), /withheld/i);
    assert.doesNotMatch(textOf(r), /\b0\.00\b/);
  } finally { await mcp.close(); }
});

test("A PAYER WITH A RHYTHM HAS A CADENCE, AND THE TOTAL IS STATED", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const account = await mcp.scope.store.accounts.create({
      sourceKey: `div-${mcp.scope.userId}`, name: "Broker", institution: null, kind: "brokerage", currency: "EUR",
    });
    let n = 0;
    for (const date of ["2025-01-15", "2025-02-15", "2025-03-15", "2025-04-15", "2025-05-15", "2025-06-15"]) {
      await mcp.scope.store.transactions.create({
        accountId: account.id, date, amount: 10, currency: "EUR", description: "Dividend ACME Corp",
        counterparty: "ACME Corp", externalId: `div-${n++}`,
      });
    }
    // Paid and taken back: a payer with no payments, so no `last_paid`.
    for (const [date, amount] of [["2025-03-01", 5], ["2025-03-02", -5]] as const) {
      await mcp.scope.store.transactions.create({
        accountId: account.id, date, amount, currency: "EUR", description: "Dividend Void Corp",
        counterparty: "Void Corp", externalId: `div-${n++}`,
      });
    }
    const r = await mcp.callTool("get_dividends");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as {
      total_received: Fig; payers: Array<{ name: string; cadence: string; payment_count: number; last_paid?: string }>;
    };
    assert.deepEqual(s.total_received.value, { amount: 60, currency: "EUR" });
    assert.equal(s.payers[0]!.name, "ACME Corp");
    assert.equal(s.payers[0]!.cadence, "MONTHLY");
    assert.deepEqual([s.payers[1]!.name, s.payers[1]!.payment_count, s.payers[1]!.last_paid], ["Void Corp", 0, undefined]);
    assert.match(textOf(r), /60\.00 EUR/);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_dividends");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.portfolio\.read/);
  } finally { await mcp.close(); }
});
