import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeCurves, type CurvePoint } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Several grants on one axis, which is what an "all agreements" view is.

   THE HARD PART IS THE DATES NEITHER GRANT SHARES. Two schedules vest on
   different days, so the merged axis carries dates one of them has never heard
   of — and on those days that grant is worth what it was worth at its own last
   tranche. A step, not a slope: interpolating would invent value on a day nothing
   vested, which is the move this section refuses everywhere else.
--------------------------------------------------------------------------- */

const p = (on: string, units: number, value: number, landed = true): CurvePoint =>
  ({ on, units, value, landed });

test("one series merges to itself", () => {
  const a = [p("2025-01-01", 100, 900), p("2026-01-01", 200, 1_800)];
  assert.deepEqual(mergeCurves([a]), a);
});

test("A SERIES HOLDS ITS LAST VALUE ON DATES IT DOES NOT HAVE", () => {
  /* THE STEP IS THE POINT. On 2025-06-01 the annual grant has not vested again
     since January, so it still contributes its January figure — not a number
     interpolated towards its June-less future. */
  const annual = [p("2025-01-01", 100, 900), p("2026-01-01", 200, 1_800)];
  const midYear = [p("2025-06-01", 50, 500)];

  assert.deepEqual(mergeCurves([annual, midYear]), [
    p("2025-01-01", 100, 900),
    p("2025-06-01", 150, 1_400),
    p("2026-01-01", 250, 2_300),
  ]);
});

test("a grant contributes nothing before its own first tranche", () => {
  /* A GRANT AWARDED NEXT YEAR IS WORTH NOTHING TODAY, and a merge that carried
     its first value backwards would show units the reader did not have. */
  const early = [p("2025-01-01", 100, 900)];
  const late = [p("2027-01-01", 400, 3_600)];
  assert.deepEqual(mergeCurves([early, late]), [
    p("2025-01-01", 100, 900),
    p("2027-01-01", 500, 4_500),
  ]);
});

test("SOLID ONLY WHERE EVERY SERIES HAS LANDED", () => {
  /* The bar is drawn solid to mean "this has happened". A date where one grant
     has vested and another has not has only partly happened, and solid would
     overclaim it. */
  const done = [p("2025-01-01", 100, 900, true)];
  const ahead = [p("2025-01-01", 50, 450, false)];
  assert.equal(mergeCurves([done, ahead])[0]!.landed, false);
  assert.equal(mergeCurves([done, done])[0]!.landed, true);
});

test("no series is no curve, and an empty one contributes nothing", () => {
  assert.deepEqual(mergeCurves([]), []);
  assert.deepEqual(mergeCurves([[]]), []);
  assert.deepEqual(mergeCurves([[p("2025-01-01", 1, 1)], []]), [p("2025-01-01", 1, 1)]);
});

test("dates come out in order however the series went in", () => {
  const a = [p("2027-01-01", 1, 1)];
  const b = [p("2025-01-01", 1, 1)];
  assert.deepEqual(mergeCurves([a, b]).map((x) => x.on), ["2025-01-01", "2027-01-01"]);
});
