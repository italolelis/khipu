import assert from "node:assert/strict";
import { test } from "node:test";
import { coverageOfPoints, coverageOfYears } from "@/lib/coverage";
import type { ValuePoint, YearReturns } from "@/lib/returns";

/* ---------------------------------------------------------------------------
   What a curve was built from, against literal arrays.

   THE CLEAN CASE IS THE ONE THAT NEEDS A TEST HERE, and it is the one a lived-in
   database tends not to exercise: when every day of a portfolio's history has at least
   one holding without a price, the branch that says "every
   holding priced on every one of them" never renders locally. A browser test can
   only assert that the stamp says one of its two things; whether the clean sentence
   is reachable at all is a question for this file.
--------------------------------------------------------------------------- */

const point = (date: string, over: Partial<ValuePoint> = {}): ValuePoint => ({
  date, value: 100, invested: 100, index: 100, ...over,
});

const year = (y: number, over: Partial<YearReturns> = {}): YearReturns => ({
  year: y, months: Array(12).fill(undefined), total: 0, incomplete: false, cumulative: 0, ...over,
});

test("A WHOLE CURVE REPORTS ZERO GAPS, which is the sentence the real database never reaches", () => {
  const c = coverageOfPoints([point("2026-01-01"), point("2026-01-02"), point("2026-01-03")]);
  assert.equal(c.points, 3);
  assert.equal(c.incomplete, 0);
  assert.equal(c.worst, undefined);
  assert.equal(c.asOf, "2026-01-03", "the newest date, so a stale figure cannot read as current");
});

test("`unpriced` ABSENT IS NOT `unpriced` ZERO, and presence is the test", () => {
  /* The field is omitted on a whole day rather than set to zero — it is on the wire
     for two thousand days — so a truthiness check would agree by accident and a
     `!== undefined` check agrees on purpose. A day carrying `unpriced: 0` is a day
     the valuation loop measured and found nothing missing on, which still counts as
     a day it looked at. */
  const absent = coverageOfPoints([point("2026-01-01")]);
  assert.equal(absent.incomplete, 0);

  const zero = coverageOfPoints([point("2026-01-01", { unpriced: 0, held: 20 })]);
  assert.equal(zero.incomplete, 1, "a measured zero was looked at, and an absent field was not");
  assert.deepEqual(zero.worst, { date: "2026-01-01", unpriced: 0, held: 20 });
});

test("THE WORST POINT IS THE WORST RATIO, not the biggest count", () => {
  /* 16 unpriced is alarming against 18 held and unremarkable against 120, and the
     reader cannot tell which from the numerator — which is why `held` is carried at
     all. Ranking by count would name the wrong day on any portfolio that grew. */
  const c = coverageOfPoints([
    point("2026-01-01", { unpriced: 16, held: 120 }),
    point("2026-01-02", { unpriced: 9, held: 10 }),
  ]);
  assert.equal(c.incomplete, 2);
  assert.equal(c.worst?.date, "2026-01-02", "ranked by count instead of by share");
});

test("a day with no denominator is not counted, because the numerator alone says nothing", () => {
  const c = coverageOfPoints([point("2026-01-01", { unpriced: 3 })]);
  assert.equal(c.incomplete, 0, "3 unpriced out of an unknown total is not a finding");
});

test("an empty curve reports nothing rather than throwing", () => {
  const c = coverageOfPoints([]);
  assert.deepEqual(c, { points: 0, incomplete: 0 });
  assert.equal(c.asOf, undefined);
});

test("THE MATRIX COUNTS YEARS, and its newest row is its FIRST", () => {
  /* The years arrive newest-first — the matrix renders them that way and its own
     browser test asserts the first row is the newest — so `asOf` is `rows[0]` here
     and `points.at(-1)` for a curve. Getting that backwards would stamp a
     seven-year table "to 2020". */
  const c = coverageOfYears([
    year(2026, { unpriced: 12, held: 31 }),
    year(2025),
    year(2024, { unpriced: 1, held: 40 }),
  ]);
  assert.equal(c.points, 3);
  assert.equal(c.asOf, "2026");
  assert.equal(c.incomplete, 2);
  assert.equal(c.worst?.date, "2026");
});

test("a whole matrix reports zero gaps too", () => {
  const c = coverageOfYears([year(2026), year(2025)]);
  assert.equal(c.incomplete, 0);
  assert.equal(c.worst, undefined);
});
