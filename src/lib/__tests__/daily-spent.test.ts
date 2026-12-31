import assert from "node:assert/strict";
import { test } from "node:test";
import { dayToDayByDay } from "@/lib/daily-spent";
import type { WindowSpendLine } from "@/domain/store";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The Overview's pace: day-to-day spending alone, to each day of the month in flight.
   `dailySpent`, the whole of Spent, is asserted through the API that serves it
   (`src/api/__tests__/daily-spent.test.ts`).
--------------------------------------------------------------------------- */

const period = (over: Partial<Period> = {}): Period => ({
  id: "2026-10", label: "October 2026", coverage: "partial", netIncome: 0, derived: false, covers: [],
  lines: [{ category: "Rent", amount: 900, bucket: "fixed" }, { category: "Food", amount: 60, bucket: "variable" }],
  ...over,
}) as unknown as Period;
const row = (date: string, category: string, spent: number, bucket: "fixed" | "variable"): WindowSpendLine => ({
  date, category, spent, bucket, description: category, counterparty: null, currency: "EUR", institution: "bank", categoryId: null,
});
const rows = [
  row("2026-10-01", "Rent", 900, "fixed"), row("2026-10-02", "Food", 40, "variable"),
  row("2026-10-04", "Food", 30, "variable"), row("2026-10-05", "Food", -10, "variable"),
  row("2026-10-20", "Food", 99, "variable"),
];
const upTo = (today: string, over: Partial<Period> = {}) =>
  dayToDayByDay({ period: period(over), rows, base: "EUR", rates: new Map() as never, today });

test("RENT ON THE FIRST IS NOT IN IT, or the pace would be past a typical month on day one", () => {
  assert.equal(upTo("2026-10-01")![0], 0);
});

test("IT RUNS TO TODAY AND STOPS THERE, and a refund takes it down", () => {
  assert.deepEqual(upTo("2026-10-05"), [0, 40, 40, 70, 60]);
});

test("A CLOSED MONTH RUNS TO ITS LAST DAY", () => {
  const days = upTo("2026-11-03")!;
  assert.equal(days.length, 31);
  assert.equal(days.at(-1), 159);
});

test("A MONTH WITH NO DAYS IN IT HAS NO LINE: typed in as totals, worked out from others, or not begun", () => {
  assert.equal(upTo("2026-10-05", { lines: [{ category: "Food", amount: 60, bucket: "variable", reconstructed: true }] } as never), undefined);
  assert.equal(upTo("2026-10-05", { derived: true }), undefined);
  assert.equal(upTo("2026-09-30"), undefined);
});
