import assert from "node:assert/strict";
import { test } from "node:test";
import { monthOf, topDayToDay, yearFlow } from "@/lib/overview-charts";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The overview's charts, as data — over the SAME closed months the score reads,
   so a bar and a point can never describe different periods.
--------------------------------------------------------------------------- */

const month = (id: string, income: number, lines: Array<[string, "fixed" | "variable" | "invest", number]>): Period =>
  ({ id, label: id, coverage: "partial", netIncome: income, derived: false,
     lines: lines.map(([category, bucket, amount]) => ({ category, bucket, amount })) }) as Period;

const periods = [
  month("2026-10", 0, [["Groceries", "variable", 50]]),           // still running: not in the window
  month("2026-08", 5_000, [["Rent", "fixed", 1_800], ["Groceries", "variable", 400], ["Travel", "variable", 900], ["ETF", "invest", 1_000]]),
  month("2026-07", 5_000, [["Rent", "fixed", 1_800], ["Groceries", "variable", 350], ["Coffee", "variable", 60], ["ETF", "invest", 1_000]]),
];
const ids = ["2026-08", "2026-07"];
/* The overview's months, reduced once on the server — what the charts are read from. */
const months = periods.map(monthOf);

test("THE FLOW IS EACH CLOSED MONTH, OLDEST FIRST, AND NOTHING ELSE", () => {
  assert.deepEqual(yearFlow(months, ids), [
    { month: "2026-07", income: 5_000, fixed: 1_800, variable: 410, invest: 1_000 },
    { month: "2026-08", income: 5_000, fixed: 1_800, variable: 1_300, invest: 1_000 },
  ]);
});

test("DAY-TO-DAY IS RANKED OVER THE YEAR, largest first, and fixed costs are not in it", () => {
  assert.deepEqual(topDayToDay(months, ids, 5), [
    { label: "Travel", amount: 900 }, { label: "Groceries", amount: 750 }, { label: "Coffee", amount: 60 },
  ]);
  assert.equal(topDayToDay(months, ids, 2).length, 2, "and only as many as asked");
});

test("A MONTH IS REDUCED ONCE: its income, its three buckets, and day-to-day by category", () => {
  assert.deepEqual(monthOf(periods[2]!), {
    month: "2026-07", income: 5_000, fixed: 1_800, variable: 410, invest: 1_000,
    dayToDay: [{ label: "Groceries", amount: 350 }, { label: "Coffee", amount: 60 }],
  });
});
