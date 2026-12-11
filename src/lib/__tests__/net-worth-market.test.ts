import assert from "node:assert/strict";
import { test } from "node:test";
import { analysePortfolio } from "@/lib/portfolio";
import { netWorth, STALE_PRICE_DAYS } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Net worth is counted at market value, per position, with unpriced positions At cost.

   THE DEFECT: `assets` and `net` summed each holding's `value`, which is COST
   BASIS, so a reader whose positions had risen saw a net worth lower than their
   own broker's. `investmentsMarketValue` existed but is withheld while any one
   position is unpriced, so it could not carry the total.

   THE RULE: per position, market value when manually entered or provided above zero, else
   that position's cost; brokerage cash at face value. A mix is only defensible
   when it says so, so the cost-fallback names, the basis marker and the stale
   prices are asserted beside the arithmetic. Invented figures only.
--------------------------------------------------------------------------- */

const TODAY = "2026-03-18";

type H = {
  name: string; value: number; accountId?: string; marketValue?: number;
  marketValueAsOf?: string; marketValueSource?: string;
};

function data(holdings: H[], accounts: FinanceData["accounts"] = []): FinanceData {
  return { accounts, holdings, properties: [], pensions: [], loans: [] } as unknown as FinanceData;
}

const CHECKING = { id: "cash", name: "Current", kind: "checking", currency: "EUR", balance: 1_000, baseBalance: 1_000 };
const BROKER = { id: "brok", name: "Broker", kind: "brokerage", currency: "EUR", balance: 500, baseBalance: 500 };
const PENSION = { id: "pens", name: "Pot", kind: "pension", currency: "EUR", balance: 0, baseBalance: 0 };
const accounts = [CHECKING, BROKER] as unknown as FinanceData["accounts"];

test("ALL PRICED: net worth counts market value, cost stays as its own figure, basis is market", () => {
  const nw = netWorth(data([
    { name: "Fund A", value: 1_000, marketValue: 1_500, marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
    { name: "Fund B", value: 2_000, marketValue: 1_800, marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
  ], accounts), TODAY);

  assert.equal(nw.investments, 3_500, "cost basis (3,000) plus broker cash (500), unchanged");
  assert.equal(nw.investmentsValue, 3_800, "market 3,300 plus broker cash 500");
  assert.equal(nw.investmentsMarketValue, 3_800);
  assert.equal(nw.assets, 1_000 + 3_800);
  assert.equal(nw.net, nw.assets);
  assert.equal(nw.investmentsBasis, "market");
  assert.deepEqual(nw.costFallbackPositions, []);
  assert.deepEqual(nw.stalePositions, []);
  assert.equal(nw.oldestPriceDate, "2026-03-17");
});

test("MIXED: an unpriced position is counted at ITS cost, named, and the basis says mixed", () => {
  const nw = netWorth(data([
    { name: "Fund A", value: 1_000, marketValue: 1_500, marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
    { name: "Fund B", value: 2_000 },
  ], accounts), TODAY);

  assert.equal(nw.investmentsValue, 1_500 + 2_000 + 500);
  assert.equal(nw.assets, 1_000 + 4_000);
  assert.equal(nw.investmentsBasis, "mixed");
  assert.deepEqual(nw.costFallbackPositions, ["Fund B"]);
  assert.equal(nw.investmentsMarketValue, null, "the market-only figure still waits for every price");
  assert.equal(nw.unpricedPositions, 1);
});

test("NONE PRICED: net worth equals the cost-based total it replaced, and says mixed", () => {
  const nw = netWorth(data([
    { name: "Fund A", value: 1_000 }, { name: "Fund B", value: 2_000 },
  ], accounts), TODAY);

  assert.equal(nw.investmentsValue, nw.investments);
  assert.equal(nw.assets, 1_000 + 3_500);
  assert.equal(nw.investmentsBasis, "mixed");
  assert.deepEqual(nw.costFallbackPositions, ["Fund A", "Fund B"]);
  assert.equal(nw.oldestPriceDate, undefined);
});

test("A PROVIDER ZERO IS UNPRICED", () => {
  /* MUTATION GUARD: `=== undefined` counted this as priced and took the position
     to zero, which `analysePortfolio` (`> 0`) already refused to do. */
  const nw = netWorth(data([{ name: "Fund A", value: 1_000, marketValue: 0 }], accounts), TODAY);

  assert.equal(nw.investmentsValue, 1_000 + 500);
  assert.equal(nw.unpricedPositions, 1);
  assert.deepEqual(nw.costFallbackPositions, ["Fund A"]);
  assert.equal(nw.investmentsMarketValue, null);
});

test("STALE: a provider price older than STALE_PRICE_DAYS is named; the boundary day is not", () => {
  assert.equal(STALE_PRICE_DAYS, 5);
  const nw = netWorth(data([
    { name: "Old", value: 100, marketValue: 120, marketValueAsOf: "2026-03-12", marketValueSource: "provider" },   // 6 days
    { name: "Edge", value: 100, marketValue: 120, marketValueAsOf: "2026-03-13", marketValueSource: "provider" },  // 5 days
    { name: "Fresh", value: 100, marketValue: 120, marketValueAsOf: "2026-03-18", marketValueSource: "provider" },
  ]), TODAY);

  assert.deepEqual(nw.stalePositions, [{ name: "Old", asOf: "2026-03-12" }]);
  assert.equal(nw.oldestPriceDate, "2026-03-12");
  assert.deepEqual(nw.costFallbackPositions, []);
});

test("A HAND-ENTERED VALUATION IS NOT FLAGGED STALE, because nothing could ever clear it", () => {
  const nw = netWorth(data([
    { name: "Manual", value: 100, marketValue: 120, marketValueAsOf: "2025-01-01", marketValueSource: "manual" },
  ]), TODAY);

  assert.deepEqual(nw.stalePositions, []);
  assert.equal(nw.oldestPriceDate, undefined);
  assert.equal(nw.investmentsValue, 120, "it still counts at its market value");
});

test("A FUNDED PENSION'S HOLDINGS FOLLOW THE SAME PER-POSITION RULE", () => {
  const nw = netWorth(data([
    { name: "Pot fund", value: 10_000, marketValue: 12_000, accountId: "pens", marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
    { name: "Pot unpriced", value: 500, accountId: "pens" },
  ], [PENSION] as unknown as FinanceData["accounts"]), TODAY);

  assert.equal(nw.pensions, 12_500);
  assert.equal(nw.investmentsValue, 0);
  assert.equal(nw.assets, 12_500);
  assert.deepEqual(nw.costFallbackPositions, ["Pot unpriced"], "a pension position at cost is named too");
});

test("manual zero is priced; provider zero remains at cost in both views", () => {
  const holdings = [
    { name: "Written off", value: 100, marketValue: 0, marketValueSource: "manual", marketValueAsOf: "2020-01-01" },
    { name: "No quote", value: 200, marketValue: 0, marketValueSource: "provider" },
  ];
  const nw = netWorth(data(holdings), TODAY);
  assert.equal(nw.investmentsValue, 200);
  assert.deepEqual(nw.costFallbackPositions, ["No quote"]);
  assert.deepEqual(nw.stalePositions, []);
  const manual = netWorth(data([holdings[0]!]), TODAY);
  assert.equal(manual.investmentsMarketValue, 0);
  assert.equal(manual.investmentsBasis, "market");
  const positions = analysePortfolio(holdings as FinanceData["holdings"]).positions;
  assert.deepEqual(positions.map(p => [p.name, p.priced, p.effective]), [["No quote", false, 200], ["Written off", true, 0]]);
});

test("A PROVIDER VALUE OF ZERO OR LESS IS NO PRICE IN BOTH VIEWS, A SUB-CENT ONE IS", () => {
  /* An older sync stored a zero from a zero close and a negative value from a negative one.
     Both read at cost, as they always did; the new sync writes neither. A value above zero,
     however small, is a price. A zero the reader wrote is theirs. */
  const holdings = [
    { name: "No quote", value: 200, marketValue: 0, marketValueSource: "provider" },
    { name: "Negative quote", value: 300, marketValue: -10, marketValueSource: "provider" },
    { name: "Sub-cent coin", value: 400, marketValue: 0.001, marketValueSource: "provider", marketValueAsOf: TODAY },
    { name: "Written off", value: 100, marketValue: 0, marketValueSource: "manual", marketValueAsOf: "2020-01-01" },
  ];
  const nw = netWorth(data(holdings), TODAY);
  assert.deepEqual([...nw.costFallbackPositions].sort(), ["Negative quote", "No quote"]);
  assert.ok(Math.abs(nw.investmentsValue - (200 + 300 + 0.001 + 0)) < 1e-9, `counted ${nw.investmentsValue}`);
  const positions = analysePortfolio(holdings as FinanceData["holdings"]).positions;
  const read = Object.fromEntries(positions.map(p => [p.name, [p.priced, p.effective]]));
  assert.deepEqual(read, {
    "No quote": [false, 200], "Negative quote": [false, 300], "Sub-cent coin": [true, 0.001], "Written off": [true, 0],
  });
});
