import assert from "node:assert/strict";
import { test } from "node:test";
import { baseline, totalsOfMonths, type SourceSync } from "@/lib/baseline";
import { moneyFlow } from "@/lib/pillars";
import { windowOf } from "@/lib/overview-period";
import { monthOf } from "@/lib/overview-charts";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   A MONTH NO SPENDING SOURCE REACHES IS A GAP IN THE DATA, NOT A MONTH OF NO
   SPENDING — so an average divides by the months that are covered and says how
   many that is. Found in testing: a bank whose history began partway through a
   window, behind months that held only a broker's dividends; the tiles divided
   the window's total by every month in it, understating the spending and
   inflating what was left over. Invented figures.
--------------------------------------------------------------------------- */

const gap = (month: string) => ({ month, income: 40, fixed: 0, variable: 0, invest: 0, uncovered: true });
const full = (month: string) => ({ month, income: 5_000, fixed: 1_000, variable: 800, invest: 500 });

test("AN UNCOVERED MONTH IS LEFT OUT OF THE SUMS AND COUNTED, so the divisor is the covered months", () => {
  const t = totalsOfMonths([gap("2026-01"), gap("2026-02"), full("2026-03"), full("2026-04")]);
  assert.equal(t.months, 2);
  assert.equal(t.income, 10_000);
  assert.equal(t.uncoveredMonths, 2);
  assert.deepEqual(t.ids, ["2026-01", "2026-02", "2026-03", "2026-04"], "every month asked for stays listed");
});

test("A WINDOW WITH NO UNCOVERED MONTH CARRIES NO COUNT", () => {
  assert.equal(totalsOfMonths([full("2026-03")]).uncoveredMonths, undefined);
});

test("THE MONEY FLOW AVERAGES OVER THE COVERED MONTHS AND SAYS HOW MANY THAT IS", () => {
  const months = [...["01", "02", "03", "04", "05", "06"].map((m) => gap(`2026-${m}`)),
    ...["07", "08", "09", "10", "11", "12"].map((m) => full(`2026-${m}`))];
  const f = moneyFlow(totalsOfMonths(months), 20);
  assert.equal(f.kind, "known");
  if (f.kind !== "known") return;
  assert.equal(f.months, 6);
  assert.equal(f.income, 5_000, "a month is the covered months' average, not the twelve-month total over twelve");
  assert.equal(f.spent.amount, 1_800);
  assert.deepEqual(f.uncovered, { months: 6, of: 12 });
});

test("A WINDOW OF NOTHING BUT UNCOVERED MONTHS IS WITHHELD, and says it is the data that is missing", () => {
  const f = moneyFlow(totalsOfMonths([gap("2026-01"), gap("2026-02")]), 20);
  assert.equal(f.kind, "withheld");
  if (f.kind !== "withheld") return;
  assert.match(f.reason, /gap in the data/);
});

test("THE OVERVIEW'S WINDOW SUMS ONLY COVERED MONTHS BUT STILL DRAWS EVERY ONE, marked", () => {
  const months = [full("2026-04"), full("2026-03"), gap("2026-02"), gap("2026-01")].map((m) => ({ ...m, dayToDay: [] }));
  const w = windowOf({ preset: "12m" }, months, "2026-05-10", months.map((m) => m.month));
  assert.equal(w.view.year.months, 2);
  assert.equal(w.view.year.uncoveredMonths, 2);
  assert.deepEqual(w.view.flow.map((f) => [f.month, !!f.uncovered]),
    [["2026-01", true], ["2026-02", true], ["2026-03", false], ["2026-04", false]]);
});

test("THE READ MODEL'S FLAG REACHES THE OVERVIEW'S MONTH", () => {
  const p = { id: "2026-02", label: "Feb", coverage: "partial", netIncome: 40, derived: false, lines: [], noSpendingData: true } as Period;
  assert.equal(monthOf(p).uncovered, true);
  assert.equal(monthOf({ ...p, noSpendingData: undefined }).uncovered, undefined);
});

const month = (id: string, netIncome: number, variable: number, noSpendingData = false): Period => ({
  id, label: id, coverage: "partial", netIncome, derived: false, ...(noSpendingData ? { noSpendingData } : {}),
  lines: [{ category: "Food", amount: variable, bucket: "variable" }],
} as Period);
const at = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;
const healthy: SourceSync[] = [{ sourceId: "kraken", name: "Kraken", lastSyncedAt: at("2026-10-03"), failing: false }];

test("A TYPICAL MONTH IS NOT MADE OF A MONTH WITH NO SPENDING DATA, even one that had income", () => {
  const periods = [
    month("2026-09", 5_000, 800), month("2026-08", 5_000, 900),
    month("2026-07", 60, 0, true), month("2026-06", 5_000, 700),
  ];
  const b = baseline(periods, { today: "2026-10-03", sources: healthy });
  assert.deepEqual(b.months, ["2026-09", "2026-08", "2026-06"]);
  assert.equal(b.year?.months, 3);
  assert.equal(b.year?.uncoveredMonths, 1);
});

test("A WINDOW SHORT FOR TWO REASONS NAMES BOTH, and does not say no month had bank data", () => {
  const year = {
    ids: ["2026-01", "2026-02", "2026-03"], months: 0, income: 0, fixed: 0, variable: 0, invested: 0,
    uncoveredMonths: 2, ownGapMonths: 1,
  } as unknown as Parameters<typeof moneyFlow>[0];
  const flow = moneyFlow(year, 20);
  assert.equal(flow.kind, "withheld");
  if (flow.kind !== "withheld") return;
  assert.match(flow.reason, /^no bank has data for 2 of the closed months/);
  assert.match(flow.reason, /accounts Khipu does not hold/);
  assert.doesNotMatch(flow.reason, /any of the closed months/);
});
