import assert from "node:assert/strict";
import { test } from "node:test";
import { netSalesNote } from "@/lib/net-sales";
import { cashflowMetrics } from "@/lib/selectors";
import { moneyFlow } from "@/lib/pillars";
import { healthScore, type ScoreInputs } from "@/lib/health-score";
import { totalsOfMonths } from "@/lib/baseline";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   THE SURFACES THAT SHOW A SAVINGS RATE NAME A NET SALE, AND NONE PRINTS 0% FOR
   A MONTH THAT HAS NO INCOME.

   One sentence (`netSalesNote`) is worded in one place; this file checks that
   each place a rate is shown reads it, from the same `netSales` the rollup
   emits, and that a rate with no income behind it is a reason and not a zero.
--------------------------------------------------------------------------- */

const period = (netIncome: number, over: Partial<Period> = {}): Period => ({
  id: "2026-08", label: "Aug", coverage: "full", netIncome, derived: false,
  lines: [
    { category: "Rent", amount: 900, bucket: "fixed" },
    { category: "Investments, net of sales", amount: 500, bucket: "invest" },
    { category: "Food", amount: 300, bucket: "variable" },
  ],
  ...over,
} as Period);

test("THE SENTENCE IS ONE SENTENCE", () => {
  assert.equal(netSalesNote(1234.4, "EUR"), "Net sales €1,234, not counted as income or saving.");
});

test("A MONTH WITH INCOME STATES ITS RATE; A MONTH WITHOUT WITHHOLDS IT WITH A REASON", () => {
  const paid = cashflowMetrics(period(5_000));
  assert.equal(paid.savingsRate, 10);
  assert.equal(paid.savingsWithheld, undefined);
  const unpaid = cashflowMetrics(period(0));
  assert.match(unpaid.savingsWithheld ?? "", /not a savings rate of zero/);
  assert.equal(unpaid.hasIncome, false);
});

test("THE OVERVIEW'S MONEY FLOW CARRIES THE WINDOW'S NET SALES", () => {
  const year = totalsOfMonths([
    { month: "2026-07", income: 5_000, fixed: 900, variable: 300, invest: 0, netSales: 250 },
    { month: "2026-08", income: 5_000, fixed: 900, variable: 300, invest: 500 },
  ]);
  const f = moneyFlow(year, 20);
  assert.equal(f.kind, "known");
  if (f.kind === "known") assert.equal(f.netSales, 250);
  const none = moneyFlow(totalsOfMonths([{ month: "2026-08", income: 5_000, fixed: 900, variable: 300, invest: 500 }]), 20);
  assert.equal(none.kind, "known");
  if (none.kind === "known") assert.equal(none.netSales, undefined);
});

test("THE HEALTH SCORE'S INVESTING CHECK NAMES THE NET SALES BESIDE ITS RATE", () => {
  const input: ScoreInputs = {
    months: 12, income: 60_000, fixed: 20_000, variable: 10_000, invest: 6_000, investedMonths: 10,
    checking: 3_000, savings: 20_000, emergencyMonths: 6, targetInvestRate: 20,
    pension: { held: 0, contributing: false }, classes: [{ label: "Cash", value: 23_000 }], currency: "EUR",
    netSales: 800,
  };
  const found = healthScore(input).checks.find((c) => c.id === "invest-rate")!.found;
  assert.match(found ?? "", /Net sales €800, not counted as income or saving/);
  const quiet = healthScore({ ...input, netSales: undefined }).checks.find((c) => c.id === "invest-rate")!.found;
  assert.doesNotMatch(quiet ?? "", /Net sales/);
});
