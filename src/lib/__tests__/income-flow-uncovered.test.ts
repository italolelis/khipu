import assert from "node:assert/strict";
import { test } from "node:test";
import { incomeFlows } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   THE MONTHLY AVERAGE OF THE INCOME SECTION IS OVER THE MONTHS A SPENDING SOURCE
   REACHES. Found in testing alongside the Overview's tiles: a window whose first
   months held only a broker's dividends divided the spending by every month in
   it, so "left over" read too high. Invented figures.
--------------------------------------------------------------------------- */

const month = (id: string, netIncome: number, rent: number, noSpendingData = false): Period => ({
  id, label: id, coverage: "partial", derived: false, netIncome, ...(noSpendingData ? { noSpendingData } : {}),
  lines: [{ category: "Rent", bucket: "fixed", amount: rent }],
} as Period);

const periods = [
  month("2026-04", 3_000, 1_000), month("2026-03", 3_000, 1_000),
  month("2026-02", 20, 0, true), month("2026-01", 20, 0, true),
];
const closed = ["2026-04", "2026-03", "2026-02", "2026-01"];

test("THE AVERAGE DIVIDES BY THE COVERED MONTHS AND SAYS HOW MANY OF HOW MANY", () => {
  const avg = incomeFlows(periods, closed, "2026-05-12").windows.avg;
  assert.ok("income" in avg);
  if (!("income" in avg)) return;
  assert.deepEqual(avg.months, ["2026-03", "2026-04"]);
  assert.equal(avg.income, 3_000);
  assert.equal(avg.chain.committed, 1_000);
  assert.deepEqual(avg.uncovered, { months: 2, of: 4 });
});

test("A YEAR TO DATE IS A TOTAL, NOT AN AVERAGE: it keeps every month and names none as a gap", () => {
  const ytd = incomeFlows(periods, closed, "2026-05-12").windows.ytd;
  assert.ok("income" in ytd);
  if (!("income" in ytd)) return;
  assert.equal(ytd.months.length, 4);
  assert.equal(ytd.uncovered, undefined);
});

test("AN AVERAGE OVER NOTHING BUT UNCOVERED MONTHS IS WITHHELD, as a gap in the data", () => {
  const avg = incomeFlows([month("2026-02", 20, 0, true), month("2026-01", 20, 0, true)], ["2026-02", "2026-01"], "2026-05-12").windows.avg;
  assert.ok("withheld" in avg);
  if ("withheld" in avg) assert.match(avg.withheld, /gap in the data/);
});
