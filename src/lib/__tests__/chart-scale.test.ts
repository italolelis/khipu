import { strict as assert } from "node:assert";
import { test } from "node:test";
import { niceDomain, TICK_COUNT } from "../chart-scale";

/* ---------------------------------------------------------------------------
   The axis is arithmetic, so it is tested as arithmetic.

   The whole reason this function exists is that the ticks come out ROUND. A
   test that only checked lo <= hi would pass on the code it replaced.
--------------------------------------------------------------------------- */

/** Rebuild the ticks exactly as the chart does. */
function ticksFor(lo: number, hi: number): number[] {
  const d = niceDomain(lo, hi);
  const step = (d.hi - d.lo) / d.count;
  return Array.from({ length: d.count + 1 }, (_, k) => d.lo + step * k);
}

test("a typical portfolio range comes out on round numbers", () => {
  // Values like those of an overview chart, which would produce €41,420 / €50,410
  // / €59,400 / €68,390 / €77,380 without this.
  const t = ticksFor(41_420, 77_380);
  for (const v of t) {
    assert.equal(v % 5_000, 0, `${v} is not a multiple of 5,000`);
  }
  assert.ok(t[0]! <= 41_420 && t.at(-1)! >= 77_380, "the data must stay inside the axis");
});

test("every tick sits on the same round step, at any magnitude", () => {
  const cases: Array<[number, number]> = [
    [0, 1], [0.03, 0.11], [3, 7], [12, 4_812], [41_420, 77_380],
    [-4_200, 900], [1_000_000, 9_400_000],
  ];

  for (const [lo, hi] of cases) {
    const t = ticksFor(lo, hi);
    const step = t[1]! - t[0]!;

    // Round: the step's mantissa is one of the allowed multipliers.
    const mag = 10 ** Math.floor(Math.log10(step));
    const mantissa = Number((step / mag).toPrecision(6));
    assert.ok([1, 2, 2.5, 5, 10].includes(mantissa),
      `[${lo}, ${hi}] gave a step of ${step}, mantissa ${mantissa}`);

    // Evenly spaced, and every tick a multiple of the step.
    for (let i = 1; i < t.length; i++) {
      assert.ok(Math.abs((t[i]! - t[i - 1]!) - step) < step * 1e-9, "uneven gap");
      assert.ok(Math.abs(t[i]! / step - Math.round(t[i]! / step)) < 1e-9,
        `${t[i]} is not a multiple of the step ${step}`);
    }

    assert.ok(t[0]! <= lo && t.at(-1)! >= hi, `[${lo}, ${hi}] clipped the data`);
  }
});

test("flooring the low end may add a fifth gap, and the ticks stay round", () => {
  // This is the case that breaks a naive implementation: rounding the bottom
  // down pushes the top into another step, and dividing the widened range by
  // four again un-rounds every label.
  const d = niceDomain(97, 403);
  assert.ok(d.count >= TICK_COUNT);
  const step = (d.hi - d.lo) / d.count;
  assert.equal(step, 100);
  assert.equal(d.lo, 0);
  assert.equal(d.hi, 500);
});

test("a degenerate range is handed back untouched rather than dividing by zero", () => {
  const d = niceDomain(5, 5);
  assert.ok(Number.isFinite(d.lo) && Number.isFinite(d.hi));
  assert.equal(d.count, TICK_COUNT);
});
