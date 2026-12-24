import assert from "node:assert/strict";
import { test } from "node:test";
import { incomeFor } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   THE INCOME CARD'S TYPICAL MONTH IS OVER THE MONTHS A SPENDING SOURCE REACHES.
   Found in testing alongside the Overview's tiles: a window whose first months
   held only a broker's dividends divided by every month in it. Invented figures.
--------------------------------------------------------------------------- */

const month = (id: string, netIncome: number, noSpendingData = false): Period => ({
  id, label: id, coverage: "partial", derived: false, netIncome, ...(noSpendingData ? { noSpendingData } : {}),
  lines: [{ category: "Rent", bucket: "fixed", amount: 1_000 }],
} as Period);

const periods = [month("2026-04", 3_000), month("2026-03", 3_000), month("2026-02", 20, true), month("2026-01", 20, true)];
const closed = ["2026-04", "2026-03", "2026-02", "2026-01"];

test("THE AVERAGE DIVIDES BY THE COVERED MONTHS AND SAYS HOW MANY OF HOW MANY", () => {
  const w = incomeFor(periods, closed, closed).window;
  assert.ok("income" in w);
  if (!("income" in w)) return;
  assert.deepEqual(w.months, ["2026-03", "2026-04"]);
  assert.equal(w.income, 3_000);
  assert.deepEqual(w.uncovered, { months: 2, of: 4 });
});

test("A WINDOW WHOLLY COVERED NAMES NO GAP", () => {
  const w = incomeFor(periods, closed, ["2026-04", "2026-03"]).window;
  assert.ok("income" in w);
  if ("income" in w) assert.equal(w.uncovered, undefined);
});

test("AN AVERAGE OVER NOTHING BUT UNCOVERED MONTHS IS WITHHELD, as a gap in the data", () => {
  const w = incomeFor(periods, closed, ["2026-02", "2026-01"]).window;
  assert.ok("withheld" in w);
  if ("withheld" in w) assert.match(w.withheld, /gap in the data/);
});
