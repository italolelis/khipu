import assert from "node:assert/strict";
import { test } from "node:test";
import { expectedByMonth } from "../outlook";
import { commitmentLadder, COMMITMENT_SCOPES, monthsOfScope } from "../ladder";
import type { CommitmentScope, ExpectedCharge } from "../types";

/* ---------------------------------------------------------------------------
   THE LADDER ADDS THE SCOPES UP, FROM THE SAME CHARGES THE LABELS READ (#118).

   "Committed" named three different things on three pages (subscriptions over twelve months,
   a typical month, subscriptions plus other recurring costs a year) and none of the three said
   so. The ladder is the page that puts them side by side, so its one promise is arithmetic:
   the rungs sum to the total, and the total is the figure the month-by-month card is drawn
   from. The fixture is invented; no figure here is anyone's.
--------------------------------------------------------------------------- */

const charge = (
  scope: CommitmentScope, date: string, amount: number, ref: string,
): ExpectedCharge => ({
  date, amount, currency: "EUR", categoryId: null, label: `${scope} ${ref}`,
  sourceId: scope === "property" ? "property" : "subscriptions", ref, scope,
});

const MONTHS = ["2026-09", "2026-10", "2026-11", "2026-12"];

const FIXTURE: ExpectedCharge[] = [
  charge("subscriptions", "2026-09-03", 12.99, "s1"),
  charge("subscriptions", "2026-10-03", 12.99, "s1"),
  charge("subscriptions", "2026-11-03", 12.99, "s1"),
  charge("subscriptions", "2026-11-20", 240, "s2"),
  charge("other-recurring", "2026-09-01", 1200.1, "r1"),
  charge("other-recurring", "2026-10-01", 1200.1, "r1"),
  charge("other-recurring", "2026-11-01", 1200.1, "r1"),
  charge("other-recurring", "2026-12-01", 1200.1, "r1"),
  charge("property", "2026-11-15", 9000.07, "instalment:1"),
];

test("THE RUNGS SUM TO THE TOTAL, and the total is what the month-by-month card adds up", () => {
  const months = expectedByMonth(FIXTURE, MONTHS);
  const ladder = commitmentLadder(months);

  const cardTotal = months.reduce((n, m) => n + m.total, 0);
  const rungSum = ladder.rungs.reduce((n, r) => n + r.total, 0);

  /* Cents, not floats: 12.99 and 1200.10 do not add exactly, and a ladder whose total differs
     from its rungs by 1e-12 is a ladder a reader can catch out with a calculator. */
  assert.equal(Math.round(rungSum * 100), Math.round(ladder.total * 100));
  assert.equal(Math.round(cardTotal * 100), Math.round(ladder.total * 100));
  assert.equal(ladder.total, 14_079.44);
});

test("EACH RUNG IS ITS OWN SCOPE'S CHARGES, in a fixed order, with its count", () => {
  const ladder = commitmentLadder(expectedByMonth(FIXTURE, MONTHS));

  assert.deepEqual(ladder.rungs.map((r) => r.scope), ["subscriptions", "other-recurring", "property"]);
  assert.deepEqual(ladder.rungs.map((r) => r.total), [278.97, 4800.4, 9000.07]);
  assert.deepEqual(ladder.rungs.map((r) => r.things), [2, 1, 1]);
});

test("A SCOPE WITH NOTHING IN IT IS NOT A RUNG", () => {
  /* A rung reading zero would say "this was checked and is free"; the reader who has no property
     has simply not recorded one. */
  const ladder = commitmentLadder(expectedByMonth(FIXTURE.filter((c) => c.scope !== "property"), MONTHS));

  assert.deepEqual(ladder.rungs.map((r) => r.scope), ["subscriptions", "other-recurring"]);
});

test("NOTHING RECORDED IS AN EMPTY LADDER, not a ladder of zeros", () => {
  const ladder = commitmentLadder(expectedByMonth([], MONTHS));

  assert.deepEqual(ladder.rungs, []);
  assert.equal(ladder.total, 0);
});

test("THE SUBSCRIPTIONS RUNG IS THE FIGURE THE OVERVIEW AND SUBSCRIPTIONS PAGES READ", () => {
  /* Both pages draw their timeline from `monthsOfScope(…, "subscriptions")`, so the rung and the
     two labels are one function over one list and cannot drift. */
  const months = expectedByMonth(FIXTURE, MONTHS);
  const timeline = monthsOfScope(months, "subscriptions");
  const timelineTotal = timeline.reduce((n, m) => n + m.total, 0);

  const rung = commitmentLadder(months).rungs.find((r) => r.scope === "subscriptions")!;
  assert.equal(Math.round(timelineTotal * 100), Math.round(rung.total * 100));
  assert.deepEqual(timeline.map((m) => m.month), MONTHS);
  assert.deepEqual(timeline[2]!.charges.map((c) => c.name), ["subscriptions s1", "subscriptions s2"]);
});

test("EVERY SCOPE NAMES ITSELF IN WORDS, and the words are one constant", () => {
  for (const scope of ["subscriptions", "other-recurring", "property"] as const) {
    assert.ok(COMMITMENT_SCOPES[scope].phrase.length > 0);
    assert.ok(COMMITMENT_SCOPES[scope].rung.length > 0);
  }
});
