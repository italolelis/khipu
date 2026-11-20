import assert from "node:assert/strict";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { addInstalment, createProperty } from "@/lib/property";
import { trackedCurrencies } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   An instalment's currency reaches the FX sync's list of what to fetch.

   IT IS ONE TEST IN A FILE OF ITS OWN, AND THE SPLIT IS THE POINT. It was the
   last assertion in `./property-instalments.test.ts` that could not run against
   Postgres: `trackedCurrencies` builds its list with `g.db.select(...)` — the
   SQLite query builder — and `src/lib/prices/sync.ts` belongs to the price-sync
   batch rather than to khipu-private#144. Under `DATABASE_ADAPTER=postgres` that field
   refuses, by design, so the whole file it lived in would have stayed on
   `scripts/pg-pending.txt` and taken fifteen assertions about instalment state,
   indexation, ordering and tenancy with it.

   SO IT IS PENDING ON PURPOSE AND IT IS NAMED. `pg-pending.txt` lists this file
   and `npm run test:pg` reports it as waiting for its batch. What retires the
   entry is the price-sync module moving onto the port, not anything here — and
   at that point this file should go back into its neighbour rather than stay a
   file with one test in it.

   WHAT IT ASSERTS AND WHY IT CANNOT BE ASSERTED ANYWHERE ELSE. The exclusion of
   an unconvertible property has to be temporary. The FX list was built from
   securities and accounts only, so a flat paid for in a currency the reader
   banks nothing in would never have a rate fetched — the property would be
   excluded from net worth for ever and the warning's own fix would be
   unreachable.
--------------------------------------------------------------------------- */

const USER = "1057a102-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "instalment-fx@example.invalid" });

test("a plan in a currency the reader holds no account in still gets a rate fetched", async () => {
  /* THE INSTALMENT'S CURRENCY MUST DIFFER FROM ITS PROPERTY'S, or this proves
     nothing. The first version put both in XQZ, so `properties.currency` supplied
     it and removing instalments from the tracked list changed no result — a
     mutation test caught that. A contract paid in a third currency is the case
     that only the instalments row can declare. */
  const id = await createProperty(scope, {
    name: "Exotic", countryCode: "BR", purchasePrice: 900_000,
    contractDate: "2024-11-02", currency: "BRL",
  });
  await addInstalment(scope, {
    propertyId: id, kind: "handover", dueOn: "2099-06-30", baseAmount: 100_000, currency: "XQV",
  });

  /* And asserted through the real list rather than by re-selecting the table. The
     first version inserted a row then asserted the table contained it — a
     tautology that would pass even if `fetchFx` never looked at instalments. */
  assert.ok((await trackedCurrencies(globalScope())).has("XQV"),
    "the FX sync will go and get a rate for it");
  assert.ok(
    !(await trackedCurrencies(globalScope())).has("ZZZ"),
    "and it is the declared currencies, not everything",
  );
});
