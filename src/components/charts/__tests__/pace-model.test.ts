import assert from "node:assert/strict";
import { test } from "node:test";
import { paceModel } from "@/components/charts/pace-model";

/* ---------------------------------------------------------------------------
   A MONTH STILL RUNNING, as two lines: what was spent, solid, and where it is heading.
--------------------------------------------------------------------------- */

const days = 30;
const byDay = Array.from({ length: 10 }, (_, i) => (i + 1) * 40);
const last = (path: string) => /L([\d.]+) ([\d.-]+)$/.exec(path)!.slice(1).map(Number) as [number, number];

test("THE ACTUAL LINE STOPS TODAY and the projection starts where it stops", () => {
  const m = paceModel({ byDay, typical: 1_000, days, projected: 1_200 })!;
  const [x, y] = last(m.actual);
  assert.ok(Math.abs(x - 333.33) < 0.01, "day 10 of 30 is a third of the way across");
  assert.ok(m.projection!.startsWith(`M${x} ${y}L`));
  assert.equal(last(m.projection!)[0], 1_000, "and it runs to the end of the month");
});

test("NO PROJECTION, NO DASHED LINE: too early to say, or the month is over", () => {
  assert.equal(paceModel({ byDay, typical: 1_000, days })!.projection, undefined);
  const full = Array.from({ length: 30 }, (_, i) => i * 10);
  assert.equal(paceModel({ byDay: full, typical: 1_000, days, projected: 290 })!.projection, undefined);
});

test("THE TWO END LABELS NEVER COLLIDE, and the higher figure stays on top", () => {
  for (const [typical, projected] of [[1_000, 1_010], [1_010, 1_000], [1_000, 0], [5, 5]] as const) {
    const { labels } = paceModel({ byDay: [0], typical, days, projected })!;
    assert.ok(Math.abs(labels.course - labels.typical) >= 25 - 1e-6, `${projected} against ${typical}`);
    if (projected !== typical) assert.equal(labels.course < labels.typical, projected > typical);
    for (const at of [labels.course, labels.typical]) assert.ok(at >= -1e-6 && at <= 100 + 1e-6, `a label at ${at}%`);
  }
});

test("THE AXIS HOLDS EVERY LINE, and starts at zero unless the month went below it", () => {
  const m = paceModel({ byDay, typical: 1_000, days, projected: 1_200 })!;
  assert.equal(m.lo, 0);
  assert.ok(m.hi >= 1_200);
  /* A refund on the 1st. */
  assert.ok(paceModel({ byDay: [-50, 10], typical: 100, days })!.lo <= -50);
});

test("no day spent, no drawing", () => {
  assert.equal(paceModel({ byDay: [], typical: 1_000, days }), null);
});
