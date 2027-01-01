import assert from "node:assert/strict";
import { test } from "node:test";
import { monthColumns, monthsHeadline } from "@/components/charts/month-columns-model";
import type { FlowMonth } from "@/lib/overview-charts";

/* ---------------------------------------------------------------------------
   WHAT A MONTH'S COLUMN IS, off its model: four parts of what came in, and a mark where
   more went out. The figures are worked by hand.
--------------------------------------------------------------------------- */

const month = (id: string, income: number, fixed: number, variable: number, invest: number): FlowMonth =>
  ({ month: id, income, fixed, variable, invest } as FlowMonth);

test("A COLUMN IS THE MONTH'S INCOME, split in the order of the cords, and its parts add up to it", () => {
  const { columns, top } = monthColumns([month("2026-10", 5_000, 2_000, 1_000, 500)]);
  const [c] = columns;
  assert.deepEqual(c!.parts.map((p) => [p.key, p.amount]), [["fixed", 2_000], ["variable", 1_000], ["invest", 500], ["left", 1_500]]);
  assert.equal(c!.parts.reduce((n, p) => n + p.amount, 0), 5_000);
  assert.ok(Math.abs(c!.parts.reduce((n, p) => n + p.height, 0) - (5_000 / top) * 100) < 1e-9);
  assert.equal(c!.incomeAt, undefined);
});

test("A MONTH THAT RAN SHORT IS AS TALL AS WHAT WENT OUT, with a mark where its income reached", () => {
  const { columns, top } = monthColumns([month("2026-10", 1_000, 1_200, 300, 0)]);
  const [c] = columns;
  assert.deepEqual(c!.parts.map((p) => p.key), ["fixed", "variable"], "nothing was left, so nothing is drawn as left");
  assert.equal(c!.left, -500);
  assert.equal(c!.incomeAt, (1_000 / top) * 100);
  assert.ok(c!.incomeAt! < c!.parts.reduce((n, p) => n + p.height, 0));
});

test("ROUNDING IS NOT A SHORTFALL: a month within half a unit broke even", () => {
  assert.equal(monthColumns([month("2026-10", 1_000, 1_000.3, 0, 0)]).columns[0]!.incomeAt, undefined);
});

test("THE AXIS STARTS AT ZERO, its steps are even, and it has no empty step at the top", () => {
  const { ticks, top } = monthColumns([month("2026-10", 5_100, 0, 0, 0), month("2026-11", 3_000, 0, 0, 0)]);
  assert.equal(ticks[0], 0);
  assert.equal(ticks.at(-1), top);
  const step = ticks[1]!;
  assert.ok(ticks.every((t, i) => Math.abs(t - step * i) < 1e-9));
  assert.ok(top >= 5_100 && top - step < 5_100);
});

test("A REFUND LARGER THAN THE SPENDING IS NOT A NEGATIVE LENGTH", () => {
  const { columns } = monthColumns([month("2026-10", 1_000, 200, -50, 0)]);
  assert.ok(columns[0]!.parts.every((p) => p.height > 0));
  assert.equal(columns[0]!.left, 800);
});

test("THE TITLE COUNTS: which month ran short, how many did, or which one left the most", () => {
  const good = month("2026-09", 1_000, 100, 0, 0), better = month("2026-10", 1_000, 50, 0, 0), short = month("2026-11", 1_000, 1_500, 0, 0);
  assert.equal(monthsHeadline([good, better]), "Oct 2026 left the most over");
  assert.equal(monthsHeadline([good, better, short]), "More went out than came in, in Nov 2026");
  assert.equal(monthsHeadline([good, short, { ...short, month: "2026-12" }]), "More went out than came in, in 2 of 3 months");
  assert.equal(monthsHeadline([short, { ...short, month: "2026-12" }]), "More went out than came in, every month");
  assert.equal(monthsHeadline([]), "Month by month");
});

test("MONTHS THAT TIE HAVE NO WINNER, and the title names none", () => {
  const same = [month("2026-09", 1_000, 100, 0, 0), month("2026-10", 1_000, 100, 0, 0)];
  assert.equal(monthsHeadline(same), "No month spent more than it took in");
});
