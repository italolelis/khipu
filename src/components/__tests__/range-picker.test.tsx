import assert from "node:assert/strict";
import { test } from "node:test";
import { render, text } from "@/views/__tests__/render";
import { arrowTarget, nextRange, RangePanel } from "@/components/ui/range-picker";

/* ---------------------------------------------------------------------------
   THE RANGE PICKER: presets beside a grid of months, applied with a button.
   The click rule is a pure function and the panel renders without the popover,
   so both are asserted here; opening it in a browser is the smoke suite's job.
--------------------------------------------------------------------------- */

test("TWO CLICKS MAKE A RANGE, in either order, and a third starts again", () => {
  const a = nextRange(null, "2026-03");
  assert.deepEqual(a, { from: "2026-03", to: "2026-03", picking: "end" });
  assert.deepEqual(nextRange(a, "2026-06"), { from: "2026-03", to: "2026-06", picking: "start" });
  assert.deepEqual(nextRange(a, "2026-01"), { from: "2026-01", to: "2026-03", picking: "start" }, "an earlier end is the start");
  const done = nextRange(a, "2026-06");
  assert.deepEqual(nextRange(done, "2026-09"), { from: "2026-09", to: "2026-09", picking: "end" });
});

const PRESETS = [
  [{ key: "this-year", label: "This year", detail: "Jan–Aug 2026" }],
  [{ key: "3m", label: "Last 3 months", detail: "Jun–Aug 2026" }, { key: "12m", label: "Last 12 months", detail: "Sep 2025–Aug 2026" }],
];

const panel = (over: Partial<Parameters<typeof RangePanel>[0]> = {}) => render(
  <RangePanel presets={PRESETS} value={{ preset: "3m" }} year={2026}
    draft={{ from: "2026-06", to: "2026-08", picking: "start" }}
    selectable={(m) => m >= "2025-01" && m <= "2026-08"} minYear={2025} maxYear={2026}
    onPreset={() => {}} onMonth={() => {}} onYear={() => {}} onCancel={() => {}} onApply={() => {}}
    {...over} />,
);

test("THE PRESETS ARE GROUPED, NAME THEIR MONTHS, AND MARK THE ONE IN USE", () => {
  const html = panel();
  assert.match(text(html), /This year Jan–Aug 2026/);
  assert.match(text(html), /Last 12 months Sep 2025–Aug 2026/);
  assert.equal((html.match(/data-slot="range-presets-group"/g) ?? []).length, 2);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Last 3 months/, "the preset in use is pressed");
});

test("THE GRID SHOWS A YEAR, THE RANGE ON IT, AND REFUSES MONTHS NOTHING CAN COVER", () => {
  const html = panel();
  assert.match(text(html), /2026/);
  assert.equal((html.match(/data-range="start"/g) ?? []).length, 1);
  assert.equal((html.match(/data-range="end"/g) ?? []).length, 1);
  assert.equal((html.match(/data-range="inside"/g) ?? []).length, 1, "July is inside June–August");
  /* September onwards has not closed: drawn, and disabled, because an absent
     month is itself a fact about the data. */
  assert.match(html, /aria-label="Sep 2026"[^>]*disabled=""|disabled=""[^>]*aria-label="Sep 2026"/);
  assert.match(text(html), /Jun 2026\s*–\s*Aug 2026/, "the two ends are written out");
  assert.match(html, /<output aria-label="From"[^>]*>Jun 2026<\/output>/, "as the range's value, not as a field");
  assert.match(html, /aria-label="Jul 2026, in the range"/, "a month inside the range says so");
});

test("NOTHING IS APPLIED UNTIL APPLY, and Apply waits for a range", () => {
  assert.match(panel({ draft: null }), /<button[^>]*disabled=""[^>]*>Apply<\/button>/);
  assert.doesNotMatch(panel(), /<button[^>]*disabled=""[^>]*>Apply<\/button>/);
  assert.match(text(panel()), /Cancel/);
});

test("THE YEAR STEPS STOP AT THE YEARS THERE ARE", () => {
  const html = panel({ year: 2026 });
  assert.match(html, /aria-label="Next year"[^>]*disabled=""|disabled=""[^>]*aria-label="Next year"/);
  assert.doesNotMatch(html, /aria-label="Previous year"[^>]*disabled=""|disabled=""[^>]*aria-label="Previous year"/);
});

test("ARROW KEYS MOVE ACROSS THE GRID, a row at a time up and down, past months that cannot be chosen", () => {
  const open = Array.from({ length: 12 }, (_, i) => i < 8);  // Sep–Dec not closed
  assert.equal(arrowTarget("ArrowRight", 0, open), 1);
  assert.equal(arrowTarget("ArrowDown", 1, open), 4, "down is the same month a row later");
  assert.equal(arrowTarget("ArrowUp", 1, open), 1, "no row above: focus stays");
  assert.equal(arrowTarget("ArrowRight", 7, open), 7, "nothing past the last month that can be chosen");
  assert.equal(arrowTarget("ArrowDown", 5, open), 5, "a row down is September, which cannot be chosen, then nothing");
  assert.equal(arrowTarget("ArrowLeft", 3, [true, false, false, true]), 0, "left skips what cannot be chosen");
  assert.equal(arrowTarget("Enter", 3, open), 3);
});
