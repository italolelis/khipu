import assert from "node:assert/strict";
import { test } from "node:test";
import { thin, valueCurve } from "@/lib/value-curve";
import type { Performance } from "@/lib/performance";

/* The line under the portfolio's figure: the same days Returns draws, fewer of them. */

const perf = (days: number, over: Partial<Performance> = {}) => ({
  points: Array.from({ length: days }, (_, i) => ({ date: `d${i}`, value: 100 + i, invested: 90, index: 100 })),
  ...over,
}) as unknown as Performance;

test("THINNING KEEPS THE FIRST AND THE LAST DAY, because the last is the one that is labelled", () => {
  const xs = Array.from({ length: 1_000 }, (_, i) => i);
  const out = thin(xs, 180);
  assert.equal(out[0], 0);
  assert.equal(out.at(-1), 999);
  assert.ok(out.length <= 181, `${out.length} points`);
  assert.deepEqual(thin([1, 2, 3], 180), [1, 2, 3], "a short run is left alone");
  assert.deepEqual(thin([], 180), []);
});

test("NO TRADES, OR ONE DAY OF THEM, IS NO LINE and not a line at zero", () => {
  assert.equal(valueCurve(null, 500), null);
  assert.equal(valueCurve(perf(1), 500), null);
});

test("THE CURVE CARRIES WHAT IT LEAVES OUT, so its end can be told from the total", () => {
  const c = valueCurve(perf(3, { uncoveredAccounts: [{ name: "Pension depot" }] } as Partial<Performance>), 500)!;
  assert.equal(c.total, 500);
  assert.deepEqual(c.leavesOut, ["Pension depot"]);
  assert.equal(c.points.at(-1)!.value, 102);
  assert.equal(c.withheld, undefined);
});

test("A TRADE WITH NO RATE WITHHOLDS WHAT WAS PAID IN AND KEEPS THE VALUE", () => {
  const c = valueCurve(perf(3, { tradesWithheld: "one trade has no rate" } as Partial<Performance>), 500)!;
  assert.equal(c.withheld, "one trade has no rate");
  assert.equal(c.points.length, 3);
});
