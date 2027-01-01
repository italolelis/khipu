import assert from "node:assert/strict";
import { test } from "node:test";
import { cordPath, cordsLayout, plyPaths } from "@/components/charts/cords-model";

/* ---------------------------------------------------------------------------
   THE CORDS ARE LENGTHS OF ONE THING. The claims are about proportion and about nothing
   overlapping, read off the layout and not off a drawing.
--------------------------------------------------------------------------- */

const four = [{ key: "fixed", amount: 1_800 }, { key: "variable", amount: 600 }, { key: "invest", amount: 1_200 }, { key: "left", amount: 2_400 }];

test("A CORD IS AS THICK AS ITS MONEY, on one scale", () => {
  const { cords } = cordsLayout(6_000, four)!;
  const thick = Object.fromEntries(cords.map((c) => [c.key, c.thick]));
  assert.ok(Math.abs(thick.fixed! / thick.variable! - 3) < 1e-6);
  assert.ok(Math.abs(thick.left! / thick.invest! - 2) < 1e-6);
});

test("NOTHING OVERLAPS AND NOTHING LEAVES THE BOX, however uneven the parts", () => {
  for (const parts of [four, [{ key: "a", amount: 5_990 }, { key: "b", amount: 4 }, { key: "c", amount: 3 }, { key: "d", amount: 3 }]]) {
    const { cords, trunk, height } = cordsLayout(6_000, parts)!;
    assert.ok(trunk.top >= 0 && trunk.top + trunk.height <= height + 1e-6);
    for (const [i, c] of cords.entries()) {
      assert.ok(c.knot.top >= -1e-6 && c.knot.top + c.knot.height <= height + 1e-6, `${c.key} leaves the box`);
      const next = cords[i + 1];
      if (!next) continue;
      assert.ok(c.from + c.thick <= next.from + 1e-6, `${c.key} and ${next.key} leave the trunk on top of each other`);
      /* Two lines of label each, so 48 apart. */
      assert.ok(next.centre - c.centre >= 48, `${c.key}'s label runs into ${next.key}'s`);
    }
  }
});

test("MORE OUT THAN IN CONTINUES THE TRUNK, in proportion, and is never scaled away", () => {
  const l = cordsLayout(5_000, [{ key: "fixed", amount: 4_000 }, { key: "variable", amount: 2_000 }])!;
  assert.ok(l.short, "the 1,000 nothing came in for is not drawn");
  assert.equal(l.short.top, l.trunk.top + l.trunk.height);
  const fixed = l.cords[0]!.thick;
  assert.ok(Math.abs(l.short.height / fixed - 1_000 / 4_000) < 1e-6);
  assert.equal(cordsLayout(6_000, four)!.short, undefined);
});

test("NOTHING TO DRAW IS NULL: no income, or nothing it went to", () => {
  assert.equal(cordsLayout(0, four), null);
  assert.equal(cordsLayout(6_000, []), null);
  assert.equal(cordsLayout(6_000, [{ key: "left", amount: -10 }]), null, "a negative is not a length");
});

test("a thin cord has no ply drawn on it, and a path is closed", () => {
  assert.equal(plyPaths({ from: 0, to: 0, thick: 5 }).length, 0);
  assert.equal(plyPaths({ from: 0, to: 10, thick: 30 }).length, 2);
  assert.match(cordPath({ from: 0, to: 10, thick: 30 }), /^M0 0C.*Z$/);
});
