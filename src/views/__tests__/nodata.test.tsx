import assert from "node:assert/strict";
import { test } from "node:test";
import { has, element, pageContract, reading, render, slotText } from "./render";

const { NoData } = await import("@/views/NoData");

/* ---------------------------------------------------------------------------
   The shell four routes fall back to when there is nothing to read.

   THIS IS THE STATE THE BROWSER SUITE COULD NOT SEE, and the reason the port
   starts here. Cashflow, Net worth, Portfolio and the overview each returned a
   bare `Empty` before reaching `Page` — no `h1`, no hero — and the page contract
   was enforced on every route and on only one of its two states: locally the
   database is never empty, and on CI the data-dependent assertions skipped
   themselves. Four routes out of contract, checked by fifty-five browser tests,
   none of which could reach the state.

   AS A RENDER TEST THE STATE IS THE ARGUMENT. `<NoData label="Cashflow" …/>` is
   the whole fixture, so what took an empty database and eleven minutes is now
   the cheapest test in the file — and it guards all four routes at once, because
   all four render this.

   IT IS NOT `Stub`, and the distinction is the one thing here worth breaking.
   `Stub` says "not built yet"; this says "built, and nothing recorded". Telling
   a reader with no transactions that Cashflow does not exist is a different and
   worse claim.
--------------------------------------------------------------------------- */

const draw = (label: string, unit: string) =>
  render(
    <NoData label={label} unit={unit}>
      <p>Import a bank statement and this fills itself in.</p>
    </NoData>,
  );

test("THE PAGE CONTRACT HOLDS IN THE STATE THAT BROKE IT, for all four routes", () => {
  /* The four that early-returned. One line each here; an empty database and a
     production build there, and it still could not be asserted on CI because
     the populated assertions were the ones that skipped. */
  for (const [label, unit] of [
    ["Cashflow", "months"], ["Net worth", "accounts"],
    ["Portfolio", "holdings"], ["Goals", "goals"],
  ]) {
    pageContract(draw(label, unit), `${label}, nothing recorded`);
  }
});

test("THE FIGURE IS ZERO, NOT A WITHHELD DASH AND NEVER €0", () => {
  /* Nothing here is unknown — the answer is none, and "0" is a true statement
     about it. A dash is the mark for a figure that CANNOT be computed, and a
     currency total of €0 is worse still: it reads as "we looked at your money
     and it came to nothing". */
  const html = draw("Portfolio", "holdings");
  const hero = element(html, 'data-slot="page-hero"');
  assert.ok(hero);

  assert.equal(slotText(hero, "hero-value"), "0");
  assert.equal(has(hero, "data-withheld"), false, "nothing is being withheld here");
  assert.doesNotMatch(reading(html), /€\s*0\b/);
});

test("the h1 is the page's own name, so the reader knows which route this is", () => {
  /* Four routes share this component. A generic "Nothing here" heading would
     make an empty Portfolio and an empty Cashflow the same screen. */
  assert.match(reading(draw("Net worth", "accounts")), /Net worth/);
  assert.match(reading(draw("Net worth", "accounts")), /accounts recorded yet/);
});

test("it says what the reader can do, and the marker the browser suite navigates by is there", () => {
  const html = draw("Cashflow", "months");

  assert.match(reading(html), /Import a bank statement/);
  /* `data-slot="no-data"`, which is how the tests that are still in Playwright
     tell the two states apart — several of them are about behaviour that only
     exists once there is data, and on an empty database they failed rather than
     skipped, which reads as a broken feature instead of an untested one. */
  assert.ok(element(html, 'data-slot="no-data"'), "the empty-state marker is gone");
});
