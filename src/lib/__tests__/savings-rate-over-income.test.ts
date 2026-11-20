import assert from "node:assert/strict";
import { test } from "node:test";
import { baseline, totalsOfMonths } from "@/lib/baseline";
import { healthScore, type ScoreInputs } from "@/lib/health-score";
import { moneyFlow } from "@/lib/pillars";
import { cashflowMetrics, INVESTED_MORE_THAN_INCOME, NO_INCOME_FOR_RATE } from "@/lib/selectors";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   A SAVINGS RATE ABOVE 100% IS NOT A LARGE RATE, IT IS NO RATE (ADR-0028).

   Investing more than came in means the purchase was paid from money already
   held. `invest / income` is then 150% of something that was never earned this
   month, and capping it at 100% would be a figure nobody measured. So the rate
   is withheld, with a reason of its own beside `NO_INCOME_FOR_RATE`, and the
   month is left out of a typical month the way a no-income month is.

   Invented figures throughout.
--------------------------------------------------------------------------- */

const month = (id: string, netIncome: number, invest: number): Period => ({
  id, label: id, coverage: "partial", netIncome, derived: false,
  lines: [
    { category: "Rent", amount: 500, bucket: "fixed" },
    { category: "ETF", amount: invest, bucket: "invest" },
    { category: "Food", amount: 200, bucket: "variable" },
  ],
} as Period);

test("INVESTING MORE THAN CAME IN WITHHOLDS THE RATE, with its own reason", () => {
  const m = cashflowMetrics(month("2026-03", 1_000, 1_500));
  assert.equal(m.savingsWithheld, INVESTED_MORE_THAN_INCOME);
  assert.notEqual(m.savingsWithheld, NO_INCOME_FOR_RATE);
  assert.match(INVESTED_MORE_THAN_INCOME, /invested more than came in; funded from money already held/);
  assert.equal(m.hasIncome, true, "there WAS income: the reason is not 'no income'");
});

test("INVESTING EXACTLY THE INCOME IS A RATE OF 100%, not a withheld one", () => {
  const m = cashflowMetrics(month("2026-03", 1_000, 1_000));
  assert.equal(m.savingsWithheld, undefined);
  assert.equal(m.savingsRate, 100);
});

test("NO INCOME STILL READS AS NO INCOME, not as over-investing", () => {
  assert.equal(cashflowMetrics(month("2026-03", 0, 300)).savingsWithheld, NO_INCOME_FOR_RATE);
});

test("A MONTH THAT INVESTED MORE THAN CAME IN IS NOT PART OF A TYPICAL MONTH", () => {
  const periods = [
    month("2026-09", 4_000, 6_000), // over: paid from savings
    month("2026-08", 4_000, 800),
    month("2026-07", 4_000, 800),
    month("2026-06", 4_000, 800),
  ];
  const b = baseline(periods, { today: "2026-10-15", sources: [] });
  assert.deepEqual(b.months, ["2026-08", "2026-07", "2026-06"]);
  assert.equal(b.metrics?.savingsWithheld, undefined);
  assert.equal(b.metrics?.savingsRate, 20);
});

/* A WINDOW THAT INVESTED MORE THAN IT EARNED: the same rule, over a sum. The score's
   year and the Overview's money flow divide by the window's income too. */
const inputs = (invest: number): ScoreInputs => ({
  months: 12, income: 60_000, fixed: 24_000, variable: 12_000, invest, investedMonths: 12,
  checking: 2_500, savings: 30_000, emergencyMonths: 9, targetInvestRate: 25,
  pension: { held: 0, contributing: false }, classes: [{ label: "Cash", value: 32_500 }],
});
const investCheck = (invest: number) => healthScore(inputs(invest)).checks.find((c) => c.id === "invest-rate")!;

test("THE SCORE WITHHOLDS THE INVESTING CHECK WHEN THE YEAR INVESTED MORE THAN CAME IN", () => {
  const over = investCheck(70_000);
  assert.equal(over.withheld, INVESTED_MORE_THAN_INCOME);
  assert.equal(over.points, undefined);
  assert.doesNotMatch(over.found, /\d+(\.\d+)?%/, "no percentage beside the reason");
  assert.equal(investCheck(60_000).withheld, undefined, "100% exactly is still a rate");
});

test("THE MONEY FLOW NAMES THE REASON INSTEAD OF A SHARE ABOVE 100%", () => {
  const f = (invest: number) => moneyFlow(totalsOfMonths([
    { month: "2026-01", income: 3_000, fixed: 1_000, variable: 500, invest },
  ]), 20);
  const over = f(4_500);
  assert.equal(over.kind, "known");
  if (over.kind === "known") assert.equal(over.invested.withheld, INVESTED_MORE_THAN_INCOME);
  const ok = f(3_000);
  if (ok.kind === "known") assert.equal(ok.invested.withheld, undefined);
});
