import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   A Committed property cost, as its own row — the one part of the old
   `property-claims.test.ts` that was never about the claim.

   khipu-private#149 SPLIT THE ORIGINAL FILE, AND ALMOST ALL OF IT WENT THE OTHER WAY. Every
   other test there read `claimed_by_kind` / `claimed_by_id` off the
   `transaction_allocations` VIEW for one named transaction, and no method on
   `src/domain/reporting.ts` answers that question — `claimCounts` only counts,
   `unclaimedAllocations` and `spareCharges` are filtered to what nothing has
   claimed, and `allocationsById` never says who claimed what it returns.
   Inventing a port method whose only caller would be a test is exactly what
   `src/domain/store.ts` warns against, so those tests stayed with the SQLite
   view machinery they depend on, in `./allocations-view-sqlite.test.ts` — its
   header carries the full argument and names where the derivation rule is
   still exercised on Postgres.

   THIS TEST NEVER TOUCHED THE VIEW. It asserts a `property_costs` ROW —
   `dueOn` set, `paidOn` and `transactionId` both null — which is exactly the
   shape `scope.store.properties.addCost` already returns, on either adapter.
   `due_on` is what makes a Committed cost forecastable: the table used to
   carry only `paid_on`, so an invoiced but unpaid cost had no date to be an
   Expectation on. There is deliberately no status column; the two dates
   already say it.
--------------------------------------------------------------------------- */

const USER = "c1a11ed0-7777-4777-8777-777777777777";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "claims-committed@example.invalid" });

const property = (await scope.store.properties.create({
  name: "A flat", countryCode: "DE", currency: "EUR", purchasePrice: 300_000,
})).id;

test("a Committed cost is an unpaid one with a due date, and it claims nothing yet", async () => {
  const cost = await scope.store.properties.addCost({
    propertyId: property, kind: "agent", amount: 10_710, dueOn: "2025-09-30",
  });

  assert.equal(cost.dueOn, "2025-09-30");
  assert.equal(cost.paidOn, null, "committed means invoiced and unpaid");
  assert.equal(cost.transactionId, null, "no money has moved, so nothing is claimed");
});
