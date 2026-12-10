import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render } from "./render";

mockNavigation("/cashflow/committed");

const { CashflowCommitted } = await import("@/views/CashflowCommitted");
import type { ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";

/* ---------------------------------------------------------------------------
   CASHFLOW'S COMMITTED TAB (ADR-0038, #106). The forecast card moved here as it was, so the
   assertions about it moved with it from the Month tab's test file; what is new is that the tab
   has a figure of its own, and says why when it has none.
--------------------------------------------------------------------------- */

/**
 * Four months, and the first one is part-spent.
 *
 * `typicalMonth` SKIPS IT DELIBERATELY — whatever was due on the 3rd has already
 * left and is a transaction now, so counting it drags the figure down for a
 * reason that has nothing to do with what a month costs. So the median is over
 * the other three, and their shape is the one that broke the old mean: two
 * ordinary months and one off-plan handover.
 */
const committed = (): ExpectedMonth[] => [
  { month: "2026-08", total: 300, byCategory: new Map([["c1", 300]]), charges: [] },
  { month: "2026-09", total: 620, byCategory: new Map([["c1", 620]]), charges: [] },
  { month: "2026-10", total: 620, byCategory: new Map([["c1", 620]]), charges: [] },
  { month: "2026-11", total: 12_000, byCategory: new Map([["c1", 12_000]]), charges: [] },
];


const draw = (opts: { months?: ExpectedMonth[]; excluded?: ExcludedCharge[] } = {}) => render(
  <CashflowCommitted
    currency="EUR"
    months={opts.months ?? committed()}
    excluded={opts.excluded ?? []}
    sources={["Subscriptions"]}
  />,
);

test("THE PAGE CONTRACT: with a forecast and with none", () => {
  pageContract(draw(), "/cashflow/committed");
  pageContract(draw({ months: [] }), "/cashflow/committed, nothing recorded");
});

test("THE HERO IS THE TYPICAL MONTH, a median, and says none of it has happened", () => {
  const html = draw();

  assert.equal(heroOf(html)?.value, "€620");
  assert.match(reading(html), /Already committed a month/);
  assert.match(reading(html), /none of it has happened yet/);
});

test("WITH NOTHING RECORDED THE FIGURE SAYS WHY, not zero", () => {
  const hero = heroOf(draw({ months: [] }));

  assert.ok(hero);
  assert.equal(hero.withheld, true);
  assert.match(hero.reason, /no subscription, insurance or other recurring cost is recorded/);
});

test("WITH EVERYTHING LEFT OUT THE FIGURE NAMES THAT, and the card still lists what was left out", () => {
  const html = draw({
    months: [{ month: "2026-09", total: 0, byCategory: new Map(), charges: [] }],
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  });

  assert.match(heroOf(html)?.reason ?? "", /left out for want of an exchange rate/);
  assert.match(reading(html), /Swiss policy/);
});

test("THE FORECAST SAYS NOTHING IN IT HAS HAPPENED, and names where it came from", () => {
  /* A forecast above the actuals made the page open on a number that has not
     happened yet; it keeps its prominence as the first card under the figures. */
  const read = reading(draw());

  assert.match(read, /a month, already committed/);
  assert.match(read, /over the next 4 months, from subscriptions you have recorded/);
  assert.match(read, /None of it has happened yet/);
});

test("and the typical month is a median, so one heavy month does not become every month", () => {
  /* An off-plan handover in one month made the mean true of NO month in the
     series: 620, 620 and 12,000 have a mean of €4,413 and a median of €620, and
     the mean was rendered at figure size under the words "a month, already
     committed". Nothing is hidden by the median — the window's total is beside it
     and the heaviest month is named. */
  const read = reading(draw());

  assert.match(read, /€620\s*a month, already committed/);
  assert.doesNotMatch(read, /€4,413/);
  assert.match(read, /€13,540 over the next 4 months/);
  assert.match(read, /Heaviest is Nov(ember)? 2026 at €12,000/);
});

test("A COMMITMENT THE FORECAST COULD NOT CONVERT IS NAMED BESIDE THE TOTAL", () => {
  /* Same rule Net worth follows for an account with no rate: a total that left
     something out says so where the total is, or the reader cannot know it is
     short. */
  const read = reading(draw({
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  }));

  assert.match(read, /One commitment is not\s*in this figure/);
  assert.match(read, /no rate for CHF is available/);
  assert.match(read, /Swiss policy \(CHF\s*40\)/);
});

test("and twelve charges from one commitment are one line, not twelve problems", () => {
  /* "Swiss thing, Swiss thing, Swiss thing, and 8 more" — deduped on
     (sourceId, ref), the same key the total uses. */
  const read = reading(draw({
    excluded: Array.from({ length: 12 }, (_, i) => ({
      date: `2026-${String(i + 1).padStart(2, "0")}-01`, amount: 40, currency: "CHF",
      label: "Swiss policy", sourceId: "subscriptions", ref: "sub:9",
      reason: "no rate for CHF is available",
    })),
  }));

  assert.match(read, /One commitment is not/);
  assert.doesNotMatch(read, /12 commitments|and 8 more/);
});

test("AN ALL-EXCLUDED FORECAST STILL SAYS WHAT IT LEFT OUT", () => {
  /* The card returned null when no month had a total, and took the named
     exclusions down with it — the one case where saying something matters most
     rendered nothing at all. */
  const read = reading(draw({
    months: [{ month: "2026-09", total: 0, byCategory: new Map(), charges: [] }],
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  }));

  assert.match(read, /Swiss policy/);
});

test("PRIVACY: every amount is behind <Money>", (t) => {
  privacyContract(t, "/cashflow/committed", () => draw({
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  }));
});
