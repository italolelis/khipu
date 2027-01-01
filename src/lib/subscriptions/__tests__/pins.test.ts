import assert from "node:assert/strict";
import { test } from "node:test";
import { cliffPins } from "../pins";

/* ---------------------------------------------------------------------------
   Which notice deadlines a committed-spend chart pins.

   ONE RULE FOR TWO PAGES. Subscriptions drew these and the overview now does
   too; the rule moved here so the two cannot pin different dates for the same
   contract. A pin means a cliff: a rolling contract has a notice date every
   month and missing one costs nothing, so it is never pinned.
--------------------------------------------------------------------------- */

const sub = (name: string, decision: Record<string, unknown> | null, effectiveAmount: number | null = 40) =>
  ({ id: 7, name, currency: "CHF", effectiveAmount, decision }) as never;

test("A CLIFF IS PINNED, A ROLLING CONTRACT IS NOT, AND THE PAST IS GONE", () => {
  const pins = cliffPins([
    sub("Gym", { decideBy: "2026-11-01", basis: "term", lockInMonths: 12, costOfMissing: 480, daysLeft: 29 }),
    sub("Phone", { decideBy: "2026-10-10", basis: "rolling", lockInMonths: 1, costOfMissing: 20, daysLeft: 7 }),
    sub("Old", { decideBy: "2026-09-01", basis: "term", lockInMonths: 12, costOfMissing: 99, daysLeft: -32 }),
    sub("None", null),
  ], "2026-10-03");
  assert.deepEqual(pins, [
    { subscriptionId: 7, date: "2026-11-01", name: "Gym", cost: 480, currency: "CHF", urgent: false },
  ]);
});

test("URGENT INSIDE TWO WEEKS", () => {
  const [p] = cliffPins([
    sub("Insurance", { decideBy: "2026-10-12", basis: "term", lockInMonths: 12, costOfMissing: 300, daysLeft: 9 }),
  ], "2026-10-03");
  assert.equal(p!.urgent, true);
});

test("A CONTRACT WITH NO PRICE HAS NO COST TO MISS, not a cost of zero", () => {
  const [p] = cliffPins([
    sub("Lease", { decideBy: "2026-11-01", basis: "term", lockInMonths: 12, costOfMissing: 0, daysLeft: 29 }, null),
  ], "2026-10-03");
  assert.equal(p!.cost, null);
});
