import assert from "node:assert/strict";
import { test } from "node:test";
import {
  budgetPressure, committedByCategory, expectedByMonth, typicalMonth,
} from "../outlook";
import type { ExpectedCharge } from "../types";

/* ---------------------------------------------------------------------------
   The planning arithmetic.

   The dangerous mistake in this whole area is DOUBLE COUNTING: a charge that has
   already happened is a transaction, and adding an expectation for the same
   euro would inflate every total that mixes them. The rule is enforced at the
   source (nothing on or before `from`), and the tests that matter here are the
   ones that check the two aggregates answer DIFFERENT questions without
   contradicting each other.
--------------------------------------------------------------------------- */

const charge = (
  date: string, amount: number, categoryId: string | null = "cat", ref = "1", label = "A thing",
): ExpectedCharge => ({
  date, amount, currency: "EUR", categoryId, label, sourceId: "subscriptions", ref, scope: "subscriptions",
});

test("A RUN-RATE AND A CALENDAR ARE DIFFERENT QUESTIONS", () => {
  /* A €300 yearly policy costs €25 a month to carry and lands as €300 in March.
     Both are true and they are not interchangeable: the first is what to compare
     against a monthly budget, the second is what hits the account. Conflating
     them either spikes a budget in one month or tells someone a €300 debit is
     €25. */
  const yearly = [charge("2027-03-01", 300)];

  const rate = committedByCategory(yearly, 12);
  assert.equal(rate.get("cat")!.monthly, 25);

  const months = expectedByMonth(yearly, ["2027-01", "2027-02", "2027-03", "2027-04"]);
  assert.deepEqual(months.map((m) => m.total), [0, 0, 300, 0]);
});

test("every month in the window appears, including the empty ones", () => {
  // A gap in a run of months reads as missing data rather than a free month.
  const months = expectedByMonth([charge("2026-09-04", 10)], ["2026-08", "2026-09", "2026-10"]);
  assert.equal(months.length, 3);
  assert.deepEqual(months.map((m) => m.month), ["2026-08", "2026-09", "2026-10"]);
});

test("provenance collapses to one line per commitment, not per charge", () => {
  // Twelve monthly charges from one subscription is ONE commitment. Listing it
  // twelve times would make the explanation useless.
  const monthly = Array.from({ length: 12 }, (_, i) =>
    charge(`2027-${String(i + 1).padStart(2, "0")}-05`, 12, "cat", "7", "A service"));
  const rate = committedByCategory(monthly, 12);
  const entry = rate.get("cat")!;
  assert.equal(entry.items.length, 1);
  assert.equal(entry.items[0]!.label, "A service");
  assert.equal(entry.monthly, 12);
  assert.equal(entry.items[0]!.monthly, 12);
});

test("charges with no category are kept, not silently dropped", () => {
  // Uncategorised commitments are still money. Dropping them would make the
  // totals quietly too small, which is the worst way for a total to be wrong.
  const rate = committedByCategory([charge("2027-01-05", 20, null)], 12);
  assert.ok(rate.has(null));
  assert.ok(Math.abs(rate.get(null)!.monthly - 20 / 12) < 1e-9);
});

/* ----------------------------- budget pressure --------------------------- */

const budgets = [{ categoryId: "subs", name: "Subscriptions", budget: 30 }];

test("A BUDGET SMALLER THAN ITS OWN COMMITMENTS CANNOT BE MET", () => {
  /* The finding that justifies connecting these two screens at all. A spending
     report can only say last month went over. This says no month can come in
     under, because the contracts already signed against the budget cost more
     than it allows — and nothing that looks backwards can ever say that. */
  const committed = committedByCategory([
    charge("2027-01-05", 25, "subs", "1", "One service"),
    charge("2027-01-20", 22, "subs", "2", "Another"),
  ], 1);

  const [pressure] = budgetPressure(budgets, committed);
  assert.ok(pressure, "an impossible budget was not flagged");
  assert.equal(pressure.committed, 47);
  assert.equal(pressure.over, 17);
  assert.ok(pressure.share > 1.5);
  assert.deepEqual(pressure.items.map((i) => i.label), ["One service", "Another"],
    "ordered by cost, so the thing to cancel is first");
});

test("a budget nearly consumed by commitments is flagged before it is exceeded", () => {
  // 95% gone before any discretionary spending is a budget in name only, and
  // waiting for it to tip over means warning after the fact.
  const committed = committedByCategory([charge("2027-01-05", 28.5, "subs")], 1);
  const [pressure] = budgetPressure(budgets, committed);
  assert.ok(pressure);
  assert.ok(pressure.over < 0, "not yet over");
  assert.ok(Math.abs(pressure.share - 0.95) < 1e-9);
});

test("a comfortable budget is not flagged at all", () => {
  // The page must be quiet when there is nothing to say.
  const committed = committedByCategory([charge("2027-01-05", 10, "subs")], 1);
  assert.deepEqual(budgetPressure(budgets, committed), []);
});

test("a budget with no commitments against it is never flagged", () => {
  assert.deepEqual(budgetPressure(budgets, committedByCategory([], 1)), []);
  // And a zero budget cannot divide by itself into an infinite share.
  const zero = budgetPressure(
    [{ categoryId: "subs", name: "Subscriptions", budget: 0 }],
    committedByCategory([charge("2027-01-05", 10, "subs")], 1),
  );
  for (const p of zero) assert.ok(Number.isFinite(p.share), "share was not finite");
});

test("A TYPICAL MONTH IS NOT THE AVERAGE ONCE THERE IS A BALLOON IN THE SERIES", () => {
  /* THE MEAN WAS FINE UNTIL PROPERTY ARRIVED. Twelve months of subscriptions are
     near-identical, so the mean and the median agreed and nobody had to choose.
     An off-plan purchase puts a €120,000 handover into one month and nothing
     like it into the other eleven, and the mean of that is a figure true of no
     month in the series — rendered at figure size under the words "a month,
     already committed".

     Eleven months at €2,700 and one at €122,700: the mean says €13,600, which
     the reader has never paid and never will. The median says €2,700. */
  const flat = Array.from({ length: 11 }, () => 2_700);
  const months = expectedByMonth(
    [], Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
  );
  months.forEach((m, i) => { m.total = i === 0 ? 5_000 : flat[i - 1]!; });
  months[11]!.total = 122_700;

  const mean = months.slice(1).reduce((n, m) => n + m.total, 0) / 11;
  assert.ok(mean > 13_000, `the mean is inflated by the balloon: ${Math.round(mean)}`);
  assert.equal(typicalMonth(months), 2_700, "the median is what a month actually costs");
});

test("the current month is skipped, because it is part-spent", () => {
  /* Whatever was due on the 3rd has already left and is a transaction now. A
     nearly-empty first month would drag "typical" down for a reason that has
     nothing to do with what a month costs. */
  const months = expectedByMonth([], ["2026-01", "2026-02", "2026-03"]);
  months[0]!.total = 0;
  months[1]!.total = 900;
  months[2]!.total = 900;
  assert.equal(typicalMonth(months), 900, "the zero at the front is not part of the answer");
});

test("an even number of months averages the middle pair", () => {
  const months = expectedByMonth([], ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]);
  [0, 100, 200, 400, 800].forEach((v, i) => { months[i]!.total = v; });
  // Skipping the first leaves 100, 200, 400, 800 — the middle pair is 200 and 400.
  assert.equal(typicalMonth(months), 300);
});

test("one month in the window, and there is nothing to be typical of", () => {
  assert.equal(typicalMonth(expectedByMonth([], ["2026-01"])), 0, "no division by zero");
  assert.equal(typicalMonth([]), 0);
});
