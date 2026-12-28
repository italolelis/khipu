import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OWN_TRANSFER_GAP_SHARE, OWN_TRANSFER_REMEDY, ownTransfersNote, ownTransfersWithheld, unconvertedTransfers, type OwnTransfers,
} from "@/lib/own-transfers";
import { cashflowMetrics } from "@/lib/selectors";
import { moneyFlow } from "@/lib/pillars";
import { healthScore, type ScoreInputs } from "@/lib/health-score";
import { baseline, totalsOfMonths, type SourceSync } from "@/lib/baseline";
import { monthOf } from "@/lib/overview-charts";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   MONEY MOVED TO OR FROM ACCOUNTS KHIPU DOES NOT HOLD, NAMED WHEREVER A SAVINGS
   RATE OR A SURPLUS IS SHOWN, AND THE RATE WITHHELD WHEN IT IS MOST OF THE INCOME.

   One sentence and one threshold live in `lib/own-transfers.ts`; this file checks
   each surface reads them from the `ownTransfers` the rollup puts on a month, and
   that a withheld month is left out of the baselines rather than averaged in.
   Invented figures throughout.
--------------------------------------------------------------------------- */

const gap = (inn: number, out: number): OwnTransfers => ({ in: inn, out, currency: "EUR" });

test("AN UNCONVERTED LEG WITHHOLDS EVEN WHEN THE KNOWN GAP IS SMALL", () => {
  assert.match(ownTransfersWithheld({ ...gap(0, 0), unconverted: 1 }, 5_000) ?? "", /gap could not be assessed/i);
  const totals = totalsOfMonths([{ month: "2026-07", income: 5_000, fixed: 0, variable: 0, invest: 0, ownTransfers: { ...gap(0, 0), unconverted: 1 } }]);
  assert.equal(totals.months, 0);
  assert.equal(totals.ownTransfers?.unconverted, 1);
});

test("LEGS WITH NO RATE ARE COUNTED IN WORDS, AND NONE SAYS NOTHING", () => {
  assert.equal(unconvertedTransfers(gap(10, 0)), undefined);
  assert.match(unconvertedTransfers({ ...gap(10, 0), unconverted: 1 }) ?? "", /^1 transfer has no exchange rate/);
  assert.match(unconvertedTransfers({ ...gap(10, 0), unconverted: 2 }) ?? "", /^2 transfers have no exchange rate/);
});

const period = (id: string, netIncome: number, own?: OwnTransfers): Period => ({
  id, label: id, coverage: "partial", netIncome, derived: false,
  lines: [
    { category: "Rent", amount: 1_000, bucket: "fixed" },
    { category: "ETF", amount: 500, bucket: "invest" },
    { category: "Food", amount: 300, bucket: "variable" },
  ],
  ...(own ? { ownTransfers: own } : {}),
} as Period);

test("THE SENTENCE IS ONE SENTENCE", () => {
  assert.equal(
    ownTransfersNote(gap(1234.4, 99.6)),
    "Moved to or from accounts Khipu does not hold: in €1,234, out €100 this period.",
  );
});

test("THE GAP NOTICE NAMES THE ONE ACTION THAT RESTORES A SOLE TRADER'S INCOME (ADR-0029)", () => {
  assert.equal(OWN_TRANSFER_REMEDY, "If this is your business paying you, file it as income with a Rule.");
  // Where a sole trader meets the gap: the month whose rate is withheld for it.
  assert.match(ownTransfersWithheld(gap(4_000, 0), 5_000) ?? "", /If this is your business paying you, file it as income/);
  // Not where nothing is withheld, and not in the one-sentence note the AI and the
  // health score quote (they have no Rule to offer).
  assert.equal(ownTransfersWithheld(gap(10, 0), 5_000), undefined);
  assert.doesNotMatch(ownTransfersNote(gap(4_000, 0)), /business/);
});

test("THE THRESHOLD IS HALF OF THE REMAINING INCOME, GROSS, AND THE REASON NAMES THE AMOUNT", () => {
  assert.equal(OWN_TRANSFER_GAP_SHARE, 0.5);
  // Exactly half is not over it; a euro more is.
  assert.equal(ownTransfersWithheld(gap(1_500, 1_500), 6_000), undefined);
  const over = ownTransfersWithheld(gap(1_500, 1_501), 6_000);
  assert.match(over ?? "", /€3,001 moved to or from accounts Khipu does not hold/);
  assert.match(over ?? "", /€6,000 of income/);
  assert.equal(ownTransfersWithheld(undefined, 6_000), undefined);
  // A round trip counts in both directions, which is what makes gross conservative.
  assert.notEqual(ownTransfersWithheld(gap(2_000, 2_000), 6_000), undefined);
});

test("A MONTH WHOSE GAP IS MOST OF ITS INCOME HAS NO SAVINGS RATE; ONE WITH A SMALL GAP DOES", () => {
  const small = cashflowMetrics(period("2026-08", 5_000, gap(400, 300)));
  assert.equal(small.savingsWithheld, undefined);
  assert.equal(small.savingsRate, 10);
  assert.deepEqual(small.ownTransfers, gap(400, 300), "the gap travels with the metrics, rate or not");

  const big = cashflowMetrics(period("2026-08", 1_000, gap(900, 0)));
  assert.match(big.savingsWithheld ?? "", /€900 moved to or from accounts Khipu does not hold/);
  assert.equal(big.hasIncome, true, "income landed, so this is not the no-income reason");

  // No income at all stays the no-income reason, not a division by zero in this one.
  assert.match(cashflowMetrics(period("2026-08", 0, gap(10, 0))).savingsWithheld ?? "", /no income landed/);
});

test("THE TYPICAL MONTH LEAVES A WITHHELD MONTH OUT, AND CARRIES THE MEDIAN GAP", () => {
  const sources: SourceSync[] = [];
  const ps = [
    period("2026-09", 1_000, gap(5_000, 0)),   // most of its income is an unseen inflow
    period("2026-08", 5_000, gap(200, 100)),
    period("2026-07", 5_000, gap(400, 100)),
    period("2026-06", 5_000),
  ];
  const b = baseline(ps, { today: "2026-10-03", sources });
  assert.deepEqual(b.months, ["2026-08", "2026-07", "2026-06"], "the withheld month is not one of the three");
  assert.equal(b.metrics?.netIncome, 5_000);
  assert.equal(b.metrics?.savingsWithheld, undefined);
  assert.deepEqual(b.metrics?.ownTransfers, gap(200, 100), "the median of 200/400/0 and of 100/100/0");
  assert.equal(b.closedThrough, "2026-09");
});

test("WHEN EVERY CLOSED MONTH IS GAPPY THE TYPICAL RATE IS WITHHELD, NOT SHOWN FROM A MEDIAN OF NOTHING", () => {
  const ps = [period("2026-09", 1_000, gap(5_000, 0)), period("2026-08", 1_000, gap(4_000, 0))];
  const b = baseline(ps, { today: "2026-10-03", sources: [] });
  assert.match(b.metrics?.savingsWithheld ?? "", /moved to or from accounts Khipu does not hold/);
});

test("A WINDOW'S TOTALS SKIP A WITHHELD MONTH IN BOTH HALVES OF THE RATIO, BUT NAME ITS GAP", () => {
  const year = totalsOfMonths([
    { month: "2026-07", income: 5_000, fixed: 1_000, variable: 300, invest: 500, ownTransfers: gap(100, 0) },
    { month: "2026-08", income: 1_000, fixed: 1_000, variable: 300, invest: 4_000, ownTransfers: gap(5_000, 0) },
  ]);
  assert.equal(year.months, 1);
  assert.deepEqual(year.ids, ["2026-07", "2026-08"], "ids are the months asked for");
  assert.equal(year.income, 5_000);
  assert.equal(year.invest, 500, "the withheld month's 4,000 is not in the investing");
  assert.deepEqual(year.ownTransfers, gap(5_100, 0), "the gap is over every month, withheld ones included");
  assert.equal(year.ownGapMonths, 1);

  const none = totalsOfMonths([{ month: "2026-07", income: 5_000, fixed: 1_000, variable: 300, invest: 500 }]);
  assert.equal(none.ownTransfers, undefined);
  assert.equal(none.ownGapMonths, undefined);
});

test("THE OVERVIEW'S MONEY FLOW CARRIES THE GAP, AND WITHHOLDS WHEN NO MONTH IS LEFT", () => {
  const f = moneyFlow(totalsOfMonths([
    { month: "2026-07", income: 5_000, fixed: 1_000, variable: 300, invest: 500, ownTransfers: gap(100, 50) },
  ]), 20);
  assert.equal(f.kind, "known");
  if (f.kind === "known") {
    assert.deepEqual(f.ownTransfers, gap(100, 50));
    assert.equal(f.ownGapMonths, undefined);
  }
  const all = moneyFlow(totalsOfMonths([
    { month: "2026-08", income: 1_000, fixed: 1_000, variable: 300, invest: 0, ownTransfers: gap(5_000, 0) },
  ]), 20);
  assert.equal(all.kind, "withheld");
  if (all.kind === "withheld") assert.match(all.reason, /Moved to or from accounts Khipu does not hold: in €5,000/);
});

test("A MONTH OF THE READ MODEL KEEPS ITS GAP WHEN IT IS REDUCED FOR THE OVERVIEW", () => {
  assert.deepEqual(monthOf(period("2026-08", 5_000, gap(100, 0))).ownTransfers, gap(100, 0));
  assert.equal(monthOf(period("2026-08", 5_000)).ownTransfers, undefined);
});

test("THE HEALTH SCORE'S INVESTING CHECK NAMES THE GAP BESIDE ITS RATE, AND THE MONTHS LEFT OUT", () => {
  const input: ScoreInputs = {
    months: 11, income: 60_000, fixed: 20_000, variable: 10_000, invest: 6_000, investedMonths: 10,
    checking: 3_000, savings: 20_000, emergencyMonths: 6, targetInvestRate: 20,
    pension: { held: 0, contributing: false }, classes: [{ label: "Cash", value: 23_000 }], currency: "EUR",
    ownTransfers: gap(800, 300), ownGapMonths: 1,
  };
  const found = healthScore(input).checks.find((c) => c.id === "invest-rate")!.found;
  assert.match(found ?? "", /Moved to or from accounts Khipu does not hold: in €800, out €300 this period/);
  assert.match(found ?? "", /One month is left out of these figures/);
  const quiet = healthScore({ ...input, ownTransfers: undefined, ownGapMonths: undefined })
    .checks.find((c) => c.id === "invest-rate")!.found;
  assert.doesNotMatch(quiet ?? "", /Khipu does not hold/);

  // A year of nothing but gappy months is not "no closed month on record".
  const none = healthScore({ ...input, months: 0, income: 0, fixed: 0, variable: 0, invest: 0, investedMonths: 0 });
  const check = none.checks.find((c) => c.id === "invest-rate")!;
  assert.match(check.withheld ?? "", /every closed month moved most of its income/);
});

test("A MONTH WITH NO INCOME IS SUMMED, own-name leg or not: its spending is not dropped", () => {
  const gap = { in: 0, out: 10, currency: "EUR" };
  const quiet = { month: "2026-03", income: 0, fixed: 1_200, variable: 600, invest: 0 };
  const paid = { month: "2026-04", income: 4_000, fixed: 1_200, variable: 600, invest: 300 };
  // Control: the same months with no transfer at all.
  const without = totalsOfMonths([quiet, paid]);
  const withLeg = totalsOfMonths([{ ...quiet, ownTransfers: gap }, paid]);
  assert.deepEqual([withLeg.months, withLeg.fixed, withLeg.variable], [without.months, without.fixed, without.variable]);
  assert.equal(withLeg.ownGapMonths, undefined);
  // A month WITH income whose gap is most of it is still left out (the rule this narrows).
  const swamped = totalsOfMonths([{ ...paid, ownTransfers: { in: 3_900, out: 0, currency: "EUR" } }, quiet]);
  assert.equal(swamped.ownGapMonths, 1);
});
