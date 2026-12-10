import assert from "node:assert/strict";
import { test } from "node:test";
import { analysePortfolio } from "@/lib/portfolio";
import { BROKER_DEBIT_LABEL, netWorth, ownedByKind, portfolioHoldings } from "@/lib/selectors";
import { healthScore } from "@/lib/health-score";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   THE OVERVIEW'S "WHAT YOU OWN" DONUT AND THE HEALTH SCORE'S SPREAD CHECK READ
   ONE LIST, and that list must sum to net worth's gross assets.

   The donut was built from liquid + property + pensions + the portfolio's
   classes. Brokerage cash is in `netWorth().assets` (it is in `investmentsValue`)
   and in neither of those, so the donut read less than the net worth page's
   gross assets by exactly the brokerage cash. Invented figures only (ADR-0027:
   positions at market, cost where unpriced, brokerage cash at face value).
--------------------------------------------------------------------------- */

const TODAY = "2026-03-18";

type H = {
  name: string; value: number; accountId?: string; marketValue?: number;
  marketValueAsOf?: string; marketValueSource?: string;
};

function data(holdings: H[], accounts: FinanceData["accounts"] = []): FinanceData {
  return { accounts, holdings, properties: [], pensions: [], loans: [] } as unknown as FinanceData;
}

const accounts = [
  { id: "cash", name: "Current", kind: "checking", currency: "EUR", balance: 1_000, baseBalance: 1_000 },
  { id: "brok", name: "Broker", kind: "brokerage", currency: "EUR", balance: 500, baseBalance: 500 },
] as unknown as FinanceData["accounts"];

const holdings: H[] = [
  { name: "Fund A", value: 1_000, marketValue: 1_500, marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
  { name: "Fund B", value: 2_000, marketValue: 1_800, marketValueAsOf: "2026-03-17", marketValueSource: "provider" },
];

test("THE DONUT'S SLICES SUM TO NET WORTH'S GROSS ASSETS, brokerage cash included", () => {
  const d = data(holdings, accounts);
  const nw = netWorth(d, TODAY);
  const pf = analysePortfolio(portfolioHoldings(d));
  const slices = ownedByKind(nw, pf.byAssetClass);
  const sum = slices.reduce((n, s) => n + s.value, 0);
  assert.equal(nw.assets, 1_000 + 1_500 + 1_800 + 500);
  assert.equal(sum, nw.assets, "every pound netWorth counts is on the donut, once");
});

test("BROKERAGE CASH IS CASH: it joins the Cash slice, so the Spread check does not count it as a class of its own", () => {
  const d = data(holdings, accounts);
  const nw = netWorth(d, TODAY);
  const cash = ownedByKind(nw, analysePortfolio(portfolioHoldings(d)).byAssetClass).find((s) => s.label === "Cash");
  assert.equal(cash?.value, 1_000 + 500);
});

test("A SLICE WITH NOTHING IN IT IS NOT DRAWN", () => {
  const d = data([], accounts.slice(0, 1));
  const nw = netWorth(d, TODAY);
  const slices = ownedByKind(nw, []);
  assert.deepEqual(slices.map((s) => s.label), ["Cash"]);
});

/* ---------------------------------------------------------------------------
   NEGATIVE BROKERAGE CASH. Found in review: 100 in a current account, -120 at a
   broker and 1,000 in holdings is 980 of gross assets, but the donut dropped the
   net-negative Cash slice and totalled 1,000. A donut cannot draw a negative
   part, so the debit is NAMED as its own entry: the list still sums to gross
   assets, the real cash stays a real slice, and nothing is counted twice.
--------------------------------------------------------------------------- */

const overdrawn = [
  { id: "cash", name: "Current", kind: "checking", currency: "EUR", balance: 100, baseBalance: 100 },
  { id: "brok", name: "Broker", kind: "brokerage", currency: "EUR", balance: -120, baseBalance: -120 },
] as unknown as FinanceData["accounts"];
const market = [{ name: "Fund", value: 800, marketValue: 1_000, marketValueAsOf: "2026-03-17", marketValueSource: "provider" }];

test("NEGATIVE BROKER CASH STILL RECONCILES THE LIST TO GROSS ASSETS, and is named", () => {
  const d = data(market, overdrawn);
  const nw = netWorth(d, TODAY);
  const slices = ownedByKind(nw, analysePortfolio(portfolioHoldings(d)).byAssetClass);
  assert.equal(nw.assets, 980);
  assert.equal(slices.reduce((n, s) => n + s.value, 0), nw.assets, "the donut totalled more than gross assets");
  assert.equal(slices.find((s) => s.label === "Cash")?.value, 100, "real cash is not netted away by the debit");
  assert.equal(slices.find((s) => s.label === BROKER_DEBIT_LABEL)?.value, -120);
});

test("NO DEBIT ENTRY WHEN BROKER CASH IS NOT NEGATIVE", () => {
  const d = data(holdings, accounts);
  const nw = netWorth(d, TODAY);
  const slices = ownedByKind(nw, analysePortfolio(portfolioHoldings(d)).byAssetClass);
  assert.equal(slices.find((s) => s.label === BROKER_DEBIT_LABEL), undefined);
});

test("THE SPREAD CHECK READS THE SAME LIST: the debit is no class and no security", () => {
  const d = data(market, overdrawn);
  const nw = netWorth(d, TODAY);
  const classes = ownedByKind(nw, analysePortfolio(portfolioHoldings(d)).byAssetClass);
  const score = healthScore({
    months: 12, income: 60_000, fixed: 24_000, variable: 12_000, invest: 18_000, investedMonths: 12,
    checking: 100, savings: 0, emergencyMonths: 9, targetInvestRate: 25,
    pension: { held: 0, contributing: false }, classes,
  });
  const spread = score.checks.find((c) => c.id === "diversification")!;
  assert.doesNotMatch(spread.found, new RegExp(BROKER_DEBIT_LABEL), "a debit was counted as an asset class");
  /* Cash is 100 of 980 (10%) and the fund 1,000 of 980: two classes count. */
  assert.match(spread.found, /^2 asset classes/);
  const etfs = score.checks.find((c) => c.id === "etfs")!;
  assert.match(etfs.found, /of €1,000 in securities/, "the debit was subtracted from the securities");
});
