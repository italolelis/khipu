import assert from "node:assert/strict";
import { test } from "node:test";
import { monthOf, monthsAround, topDayToDay, yearFlow } from "@/lib/overview-charts";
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

/* ---------------- the twelve months Cashflow draws beside the one it reads --------------- */

const run = (from: string, n: number) => Array.from({ length: n }, (_, i) => {
  const [y, m] = from.split("-").map(Number) as [number, number];
  const at = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7);
  return month(at, 1_000, [["Rent", "fixed", 500]]);
});
const idsAround = (ps: Period[], at: string, closed?: string) => monthsAround(ps, at, closed).map((m) => m.month);

test("STEPPING BETWEEN CLOSED MONTHS MOVES THE MARK AND NOT THE CHART", () => {
  const ps = run("2025-01", 20);                                    // to 2026-08
  const july = idsAround(ps, "2026-07", "2026-08");
  assert.equal(july.length, 12);
  assert.deepEqual(july, idsAround(ps, "2026-01", "2026-08"));
  assert.deepEqual([july[0], july.at(-1)], ["2025-09", "2026-08"]);
});

test("AN OLDER MONTH, OR ONE STILL RUNNING, ENDS THE RUN ITSELF", () => {
  const ps = run("2025-01", 21);                                    // to 2026-09, which is running
  assert.equal(idsAround(ps, "2025-06", "2026-08").at(-1), "2025-06");
  assert.equal(idsAround(ps, "2026-09", "2026-08").at(-1), "2026-09");
});

test("A MONTH WORKED OUT FROM OTHERS IS NEVER A COLUMN, and no closed month is an answer too", () => {
  const ps = [...run("2026-01", 3), { ...month("2026-04", 9_000, []), derived: true } as Period];
  assert.deepEqual(idsAround(ps, "2026-03", "2026-04"), ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(idsAround(ps, "2026-02", undefined), ["2026-01", "2026-02"]);
});
