import assert from "node:assert/strict";
import { test } from "node:test";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_portfolio` (khipu-private#272): holdings and allocation in one answer. What is proved: cost
   basis and market value are TWO fields; a position nobody priced has the first and a
   WITHHELD second WITH its reason; the total market value and gain wait for every
   position to be priced; the summary never prints a number for a withheld figure; and a
   token without the Permission gets an error naming it. Invented values only.
--------------------------------------------------------------------------- */

type Fig = { status: string; value?: { amount: number; currency: string } | number; reason?: string };
type Portfolio = {
  holdings: {
    items: Array<{ name: string; cost_basis: Fig; market_value: Fig; gain: Fig }>;
    totals: { positions: number; cost_basis: Fig; market_value: Fig; gain: Fig };
  };
  allocation: { effective_total: Fig; by_asset_class: Array<{ label: string }> };
};

type Mcp = Awaited<ReturnType<typeof startMcp>>;

async function brokerage(mcp: Mcp) {
  return mcp.scope.store.accounts.create({
    sourceKey: `broker-${mcp.scope.userId}`, name: "Broker", institution: null, kind: "brokerage", currency: "EUR",
  });
}

test("COST BASIS AND MARKET VALUE ARE SEPARATE, AND THE UNPRICED POSITION'S MARKET VALUE IS WITHHELD WITH ITS REASON", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const account = await brokerage(mcp);
    await mcp.scope.store.holdings.replace([account.id], [
      { accountId: account.id, name: "Priced Fund", value: 1000, shares: 10, isin: null, assetClass: "equity",
        marketValue: 1200, marketValueAsOf: "2026-01-02", marketValueSource: "provider" },
      { accountId: account.id, name: "Unpriced Fund", value: 500, shares: 5, isin: null, assetClass: "equity" },
    ]);
    const r = await mcp.callTool("get_portfolio");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as Portfolio;
    const priced = s.holdings.items.find((i) => i.name === "Priced Fund")!;
    const unpriced = s.holdings.items.find((i) => i.name === "Unpriced Fund")!;
    assert.deepEqual(priced.cost_basis.value, { amount: 1000, currency: "EUR" });
    assert.deepEqual(priced.market_value.value, { amount: 1200, currency: "EUR" });
    assert.deepEqual(unpriced.cost_basis.value, { amount: 500, currency: "EUR" });
    assert.equal(unpriced.market_value.status, "WITHHELD");
    assert.match(unpriced.market_value.reason!, /no market value is recorded/);
    assert.equal(unpriced.gain.status, "WITHHELD");

    assert.deepEqual(s.holdings.totals.cost_basis.value, { amount: 1500, currency: "EUR" });
    assert.equal(s.holdings.totals.market_value.status, "WITHHELD");
    assert.match(s.holdings.totals.market_value.reason!, /1 of 2 positions has no market price/);
    assert.equal(s.holdings.totals.gain.status, "WITHHELD");
    assert.ok(s.allocation.by_asset_class.length > 0);

    const text = textOf(r);
    assert.ok(!text.includes("\n"), "one line");
    assert.match(text, /1,500\.00 EUR/);
    assert.match(text, /market value withheld: .*1 of 2 positions has no market price/);
    assert.deepEqual([...mcp.requests].sort(), ["GET /api/allocation", "GET /api/holdings", "GET /api/token"]);
  } finally { await mcp.close(); }
});

test("A FULLY PRICED PORTFOLIO STATES ITS MARKET VALUE AND GAIN", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const account = await brokerage(mcp);
    await mcp.scope.store.holdings.replace([account.id], [
      { accountId: account.id, name: "Fund", value: 1000, shares: 10, isin: null, assetClass: "equity",
        marketValue: 1200, marketValueAsOf: "2026-01-02", marketValueSource: "provider" },
    ]);
    const r = await mcp.callTool("get_portfolio");
    const s = r.structuredContent as Portfolio;
    assert.deepEqual(s.holdings.totals.market_value.value, { amount: 1200, currency: "EUR" });
    assert.deepEqual(s.holdings.totals.gain.value, { amount: 200, currency: "EUR" });
    assert.match(textOf(r), /market value 1,200\.00 EUR/);
  } finally { await mcp.close(); }
});

test("AN EMPTY PORTFOLIO WITHHOLDS ITS TOTALS RATHER THAN READING ZERO", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"] });
  try {
    const r = await mcp.callTool("get_portfolio");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as Portfolio;
    assert.equal(s.holdings.totals.market_value.status, "WITHHELD");
    assert.doesNotMatch(textOf(r), /\b0\.00\b/);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_portfolio");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.portfolio\.read/);
  } finally { await mcp.close(); }
});
