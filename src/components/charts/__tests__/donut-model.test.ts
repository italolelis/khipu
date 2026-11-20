import assert from "node:assert/strict";
import { test } from "node:test";
import { DONUT_MAX, foldSlices } from "../donut-model";

/* ---------------------------------------------------------------------------
   Which slices a donut draws.

   An angle is read far less accurately than a length (docs/concepts/design.md § 6), so a
   donut is only honest with a handful of parts. Past `DONUT_MAX` the smallest
   fold into one "Other" — named, never silently dropped — and the total is
   unchanged, because a ring whose parts no longer add up to the figure beside
   it is the confidently-wrong shape this app is written against.
--------------------------------------------------------------------------- */

const s = (label: string, value: number) => ({ label, value, color: "var(--chart-1)" });

test("A FEW PARTS ARE DRAWN AS THEY ARE, largest first", () => {
  const out = foldSlices([s("B", 20), s("A", 70), s("C", 10)], "var(--muted-foreground)");
  assert.deepEqual(out.map((x) => x.label), ["A", "B", "C"]);
  assert.equal(out.reduce((n, x) => n + x.value, 0), 100);
});

test("MANY PARTS FOLD THE SMALLEST INTO ONE NAMED OTHER, and the total holds", () => {
  const many = ["A", "B", "C", "D", "E", "F", "G", "H"].map((l, i) => s(l, 80 - i * 10));
  const out = foldSlices(many, "var(--muted-foreground)");
  assert.equal(out.length, DONUT_MAX);
  const other = out.at(-1)!;
  assert.equal(other.label, "Other (3)");
  assert.match(other.note ?? "", /F, G, H/, "the folded parts are named, not dropped");
  assert.equal(other.color, "var(--muted-foreground)", "Other is not a palette slot a real part could own");
  assert.equal(out.reduce((n, x) => n + x.value, 0), many.reduce((n, x) => n + x.value, 0));
});

test("NOTHING AT OR BELOW ZERO IS AN ANGLE", () => {
  assert.deepEqual(foldSlices([s("A", 5), s("B", 0), s("C", -2)], "x").map((x) => x.label), ["A"]);
});
