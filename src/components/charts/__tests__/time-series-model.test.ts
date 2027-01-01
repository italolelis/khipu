import assert from "node:assert/strict";
import { test } from "node:test";
import { spread, timeSeries, type Series } from "../time-series-model";

/* ---------------------------------------------------------------------------
   The lines a chart draws, read as geometry and not as pixels: what the axis covers, where
   a line ends, and which area is tinted. Every y is a share of the height from the top.
--------------------------------------------------------------------------- */

const line = (key: string, values: number[]): Series => ({
  key, label: key, color: "red",
  points: values.map((value, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, value })),
});

test("ONE AXIS COVERS EVERY LINE AND THE BASELINE, with round ticks at even steps", () => {
  const m = timeSeries([line("worth", [100, 180]), line("paid", [90, 120])], 50)!;
  assert.ok(m.lo <= 50 && m.hi >= 180, `${m.lo} to ${m.hi} leaves something out`);
  assert.equal(m.ticks[0], m.lo);
  assert.equal(m.ticks.at(-1), m.hi);
  const steps = m.ticks.slice(1).map((t, i) => t - m.ticks[i]!);
  assert.equal(new Set(steps).size, 1);
});

test("THE AXIS DOES NOT GO BELOW ZERO FOR A LINE THAT NEVER DID, and does for one that has", () => {
  assert.equal(timeSeries([line("a", [0, 900])])!.lo, 0);
  assert.ok(timeSeries([line("a", [-10, 900])])!.lo <= -10);
});

test("A VALUE LINE IS NOT ANCHORED AT ZERO, or a day of small moves would be a flat stripe", () => {
  assert.ok(timeSeries([line("a", [10_000, 10_050])])!.lo > 9_000);
});

test("A FLAT LINE STILL HAS A RANGE to be drawn in", () => {
  const m = timeSeries([line("a", [5, 5, 5])])!;
  assert.ok(m.hi > m.lo);
  assert.doesNotMatch(m.lines[0]!.path, /NaN|Infinity/);
});

test("A LINE ENDS ON ITS LAST VALUE, at the height of its label", () => {
  const m = timeSeries([line("a", [10, 20, 15])])!;
  const [a] = m.lines;
  assert.equal(a!.last.value, 15);
  assert.equal(a!.last.y, ((m.hi - 15) / (m.hi - m.lo)) * 100);
  const end = a!.path.split("L").at(-1)!.split(" ").map(Number);
  assert.equal(end[0], 1000);
  assert.ok(Math.abs(end[1]! - a!.last.y * 10) < 0.1);
});

test("ONE LINE IS SHADED TO THE FLOOR, and two shade only what is between them", () => {
  const one = timeSeries([line("a", [1, 2])])!;
  assert.ok(one.under);
  assert.equal(one.between, undefined);
  const two = timeSeries([line("a", [1, 2]), line("b", [1, 1])])!;
  assert.ok(two.between);
  assert.equal(two.under, undefined);
});

test("A SINGLE DAY IS NOT A LINE: nothing is drawn, and a second series with one is left out", () => {
  assert.equal(timeSeries([line("a", [5])]), null);
  assert.equal(timeSeries([]), null);
  assert.deepEqual(timeSeries([line("a", [1, 2]), line("b", [1])])!.lines.map((l) => l.key), ["a"]);
});

test("THE DAYS NAMED UNDER IT ARE THE FIRST, THE LAST, AND AT MOST TWO BETWEEN", () => {
  const m = timeSeries([line("a", [1, 2, 3, 4, 5, 6, 7])])!;
  assert.deepEqual(m.marks.map((k) => k.date), ["2026-01-01", "2026-01-03", "2026-01-05", "2026-01-07"]);
  assert.deepEqual(timeSeries([line("a", [1, 2])])!.marks.map((k) => k.x), [0, 100]);
});

test("LABELS THAT WOULD OVERLAP ARE MOVED APART, in the order of their lines, and stay in the box", () => {
  assert.deepEqual(spread([10, 60], 20), [10, 60], "far enough apart already");
  const close = spread([50, 52], 20);
  assert.ok(close[1]! - close[0]! >= 20 - 1e-9);
  const top = spread([2, 0], 20);
  assert.ok(Math.min(...top) >= 0, `${top} is above the chart`);
  assert.ok(top[0]! > top[1]!, "the lower line's label ended up above the other's");
  assert.ok(Math.max(...spread([99, 100], 20)) <= 100);
});
