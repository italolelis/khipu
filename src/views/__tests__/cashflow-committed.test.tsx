import assert from "node:assert/strict";
import { test } from "node:test";
import { all, heroOf, mockNavigation, pageContract, privacyContract, reading, render } from "./render";

mockNavigation("/cashflow/committed");

const { CashflowCommitted } = await import("@/views/CashflowCommitted");
import { expectedByMonth, type ExpectedMonth } from "@/lib/planning/outlook";
import type { CommitmentScope, ExcludedCharge, ExpectedCharge } from "@/lib/planning/types";

/* ---------------------------------------------------------------------------
   CASHFLOW'S COMMITTED TAB (ADR-0038, #106, #118). The forecast card moved here as it was, so the
   assertions about it moved with it from the Month tab's test file; the tab has a figure of its
   own and says why when it has none. #118 added what the figure is OF: a label that names its
   scopes, a ladder whose rungs sum to a total, and no figure printed twice.
--------------------------------------------------------------------------- */

const charge = (scope: CommitmentScope, date: string, amount: number, ref: string): ExpectedCharge => ({
  date, amount, currency: "EUR", categoryId: null, label: `${scope} ${ref}`,
  sourceId: scope === "property" ? "property" : "subscriptions", ref, scope,
});

/**
 * Four months, and the first one is part-spent.
 *
 * `typicalMonth` SKIPS IT DELIBERATELY — whatever was due on the 3rd has already
 * left and is a transaction now, so counting it drags the figure down for a
 * reason that has nothing to do with what a month costs. So the median is over
 * the other three, and their shape is the one that broke the old mean: two
 * ordinary months and one off-plan handover.
 */

/* Built through `expectedByMonth`, the function the page's data comes from, so a month's total is
   its charges' sum and the ladder reads the same list the card does. Property is where the 12,000
   handover lives; the median is the same 620 it always was. */
const committed = (): ExpectedMonth[] => expectedByMonth([
  charge("subscriptions", "2026-08-03", 100, "s1"), charge("other-recurring", "2026-08-01", 200, "r1"),
  charge("subscriptions", "2026-09-03", 120, "s1"), charge("other-recurring", "2026-09-01", 200, "r1"),
  charge("property", "2026-09-15", 300, "loan:1"),
  charge("subscriptions", "2026-10-03", 120, "s1"), charge("other-recurring", "2026-10-01", 200, "r1"),
  charge("property", "2026-10-15", 300, "loan:1"),
  charge("subscriptions", "2026-11-03", 120, "s1"), charge("other-recurring", "2026-11-01", 200, "r1"),
  charge("property", "2026-11-15", 11_680, "instalment:1"),
], ["2026-08", "2026-09", "2026-10", "2026-11"]);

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
  assert.match(reading(html), /None of it has happened yet/);
});

test("THE HERO NAMES THE SCOPES IT IS A MEDIAN OF, from the ladder's own rungs (#118)", () => {
  /* "Already committed a month" covered three kinds of money and said none of them. */
  assert.match(reading(draw()),
    /Upcoming, a typical month: subscriptions, memberships and insurance; other recurring costs; property/);

  /* A reader with no property records nothing in that scope, and the label must not claim it. */
  const noProperty = draw({ months: expectedByMonth([
    charge("subscriptions", "2026-09-03", 120, "s1"), charge("other-recurring", "2026-10-01", 200, "r1"),
  ], ["2026-08", "2026-09", "2026-10"]) });
  assert.match(reading(noProperty), /Upcoming, a typical month: subscriptions, memberships and insurance; other recurring costs/);
  assert.doesNotMatch(reading(noProperty), /property/i);
});

test("THE LADDER'S RUNGS SUM TO ITS TOTAL, and the total is the twelve months the card is drawn from (#118)", () => {
  const html = draw();
  const read = reading(html);

  assert.match(read, /Subscriptions, memberships and insurance[^€]*€460/);
  assert.match(read, /Other recurring costs[^€]*€800/);
  assert.match(read, /Property[^€]*€12,280/);
  assert.match(read, /Upcoming in all, the rows added\s*€13,540/);
  assert.equal(460 + 800 + 12_280, 13_540);
});

test("EACH FIGURE PRINTS ONCE: the typical month is the hero's, the total is the ladder's (#118)", () => {
  /* #106 moved the card here with its own lead figure, so the tab opened on €620 twice and
     carried the twelve-month total in two places. */
  const html = draw();
  const read = reading(html);
  /* The months' own amounts are records under the drawing, and two of these months come to
     the typical one. The claim is about the figures the tab STATES. */
  const stated = read.replaceAll(reading(all(html, "ahead-columns")[0]!), "");

  assert.equal(stated.match(/€620/g)?.length, 1, "the typical month, once");
  assert.equal(read.match(/€13,540/g)?.length, 1, "the twelve-month total, once");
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
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available", scope: "subscriptions",
    }],
  });

  assert.match(heroOf(html)?.reason ?? "", /left out for want of an exchange rate/);
  assert.match(reading(html), /Swiss policy/);
});

test("THE MONTH CARD SAYS NOTHING IN IT HAS HAPPENED, and names where it came from", () => {
  /* A forecast above the actuals made the page open on a number that has not
     happened yet; the card now carries the shape of the months and no figure of its own. */
  const read = reading(draw());

  assert.match(read, /The next 4 months, from subscriptions you have recorded/);
  assert.match(read, /None of it has happened yet/);
});

test("and the typical month is a median, so one heavy month does not become every month", () => {
  /* An off-plan handover in one month made the mean true of NO month in the
     series: 620, 620 and 12,000 have a mean of €4,413 and a median of €620, and
     the mean was rendered at figure size. Nothing is hidden by the median: the
     window's total is on the ladder and the card names the heaviest month. */
  const read = reading(draw());

  assert.match(read, /€620/);
  assert.doesNotMatch(read, /€4,413/);
  assert.match(read, /Nov 2026 is the heaviest month ahead, at\s*€12,000/);
});

test("A COMMITMENT THE FORECAST COULD NOT CONVERT IS NAMED BESIDE THE TOTAL", () => {
  /* Same rule Net worth follows for an account with no rate: a total that left
     something out says so where the total is, or the reader cannot know it is
     short. */
  const read = reading(draw({
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available", scope: "subscriptions",
    }],
  }));

  assert.match(read, /One commitment is not\s*in these figures/);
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
      reason: "no rate for CHF is available", scope: "subscriptions" as const,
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
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available", scope: "subscriptions",
    }],
  }));

  assert.match(read, /Swiss policy/);
});

test("PRIVACY: every amount is behind <Money>", (t) => {
  privacyContract(t, "/cashflow/committed", () => draw({
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available", scope: "subscriptions",
    }],
  }));
});
