import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/property");

const { Property } = await import("@/views/Property");
const { propertyFormOptions } = await import("@/lib/property/options");
import type { PropertyRow } from "@/lib/property/present";

/* ---------------------------------------------------------------------------
   The property list, and the two claims one word carries.

   THE FIXTURE IS THE POINT ON THIS ROUTE. Every assertion below needs a
   property in a currency with no rate, or a valuation chosen over cost, or a
   missed instalment — three states of somebody's real finances that a browser
   test can only hope to find. On CI it found none of them, because CI's database
   is empty; locally it found whichever states the local data happened to hold. Both
   runs reported green over the states they could not reach.

   THE OPTIONS ARE THE REAL ONES, not a fixture. `propertyFormOptions()` reads
   the jurisdiction packs and nothing else — no database, no scope — so the
   country list the dialog offers is the country list under test. A hand-written
   pair of countries would have been a second answer to a question the app
   already answers.
--------------------------------------------------------------------------- */

const options = propertyFormOptions();

const row = (over: Partial<PropertyRow> = {}): PropertyRow => ({
  id: 1, name: "Beethovenstraße 12", countryCode: "DE", region: "BE",
  status: "held", currency: "EUR", atCost: 420_000, debt: 300_000,
  loanCount: 1, hasDrawnLoan: true,
  valueBasis: "cost", overdue: 0,
  baseValue: 420_000, baseAtCost: 420_000, baseDebt: 300_000,
  ...over,
});

const draw = (
  properties: PropertyRow[],
  unconvertible: Array<{ id: number; name: string; currency: string; value: number }> = [],
) => render(
  <Property data={{ baseCurrency: "EUR", properties, unconvertible }} options={options} currencies={[]} />,
);

test("THE PAGE CONTRACT: with properties and with none", () => {
  pageContract(draw([row()]), "/property");
  pageContract(draw([]), "/property, nothing recorded");
});

test("outstanding is withheld with the same reason as the detail when no loan is recorded", () => {
  const tile = tiles(draw([row({ debt: 0, baseDebt: 0, loanCount: 0, hasDrawnLoan: false })]))
    .find((t) => t.label === "Outstanding");
  assert.equal(tile?.withheld, true);
  assert.match(tile?.reason ?? "", /no loan recorded/);
});

test("a recorded undrawn loan is distinguished from having no loan", () => {
  const tile = tiles(draw([row({ debt: 0, baseDebt: 0, hasDrawnLoan: false })]))
    .find((t) => t.label === "Outstanding");
  assert.equal(tile?.withheld, true);
  assert.match(tile?.reason ?? "", /1 loan, none of it drawn yet/);
});

test("WITH NOTHING RECORDED THE HERO WITHHOLDS AND SAYS WHAT WOULD FILL IT", () => {
  /* The defect the type caught here was subtler than a €0: the note read
     "Nothing recorded yet" UNDER A DASH — a caption describing the figure that
     is not there. A reason says what would bring a total back. */
  const html = draw([]);
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(hero.withheld, "an absent total has to be marked, not printed");
  assert.match(hero.reason, /add a property and this becomes the total/);
  assert.doesNotMatch(reading(html), /€\s*0\b/);
});

test("and the empty section says a purchase changes nothing else until it is costed", () => {
  const html = reading(draw([]));

  assert.match(html, /Record a purchase/);
  assert.match(html, /does not change any other figure until you record what it cost/);
});

test("AN UNCONVERTIBLE PROPERTY IS NAMED, not counted at par and not behind a click", () => {
  /* The callout carries no `title` on purpose — a titled Callout starts
     collapsed, and the body IS the list of names. "Named behind a disclosure" is
     not named. */
  const html = reading(draw(
    [row(), row({ id: 2, name: "Rua Augusta 40", currency: "BRL", baseValue: null, baseDebt: null, baseAtCost: null })],
    [{ id: 2, name: "Rua Augusta 40", currency: "BRL", value: 900_000 }],
  ));

  assert.match(html, /Rua Augusta 40 holds R\$900,000 and no rate for BRL is available/);
  assert.match(html, /neither it nor anything borrowed against it is counted above/);
});

test("an unpriced property shows a dash in the Value column rather than a converted guess", () => {
  /* Printing the local figure under a column headed in the reporting currency
     would read as converted, which is the 12% overstatement `baseBalance` exists
     to prevent, reappearing one layer up. */
  const html = reading(draw([row({ baseValue: null, currency: "BRL", atCost: 900_000 })]));

  assert.doesNotMatch(html, /€\s*900,000/);
  assert.match(html, /—/);
});

test("EVERY TOTAL IS OVER THE SAME SET, so equity is not understated by an excluded debt", () => {
  /* Summing debt across all properties while the value total excluded some
     understates equity by exactly the debt of whatever was left out — and the
     callout would only have named the value as missing. */
  const html = draw([
    row({ baseValue: 400_000, baseAtCost: 400_000, baseDebt: 250_000 }),
    row({ id: 2, name: "Rua Augusta 40", baseValue: null, baseAtCost: null, baseDebt: null, debt: 500_000 }),
  ]);
  const read = reading(html);

  /* 400,000 counted, 250,000 owed against it. The excluded property's 500,000 of
     debt is in neither figure. */
  assert.match(read, /€400,000/);
  assert.match(read, /€250,000/);
  assert.match(read, /€150,000/, "equity at cost is 400,000 − 250,000 over the counted set");
  assert.doesNotMatch(read, /€750,000|-€350,000|−€350,000/);
});

test("A VALUATION IN THE SET SAYS SO TWICE, because 'at cost' means two things otherwise", () => {
  /* The hero may be a valuation and the equity tile is always at cost. One label
     with two definitions is the failure docs/concepts/design.md calls "two right numbers for
     one word", so where they can disagree, both say which they are. */
  const withValuation = reading(draw([row({ valueBasis: "valuation" })]));
  const atCostOnly = reading(draw([row()]));

  assert.match(withValuation, /at cost, except where a valuation has been chosen/);
  assert.match(withValuation, /at cost, which is not the figure above/);
  assert.doesNotMatch(atCostOnly, /which is not the figure above/);
});

test("a missed instalment is on the list, not only on the page you have to open", () => {
  const html = reading(draw([row({ overdue: 2 })]));

  assert.match(html, /2 overdue/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/property", () => draw([row()])));
