import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { ingest } from "@/lib/sources/importer";
import { getCachedAdvice, promptHash } from "../advice";

/* ---------------------------------------------------------------------------
   A plan written a moment ago is not stale.

   THE FINGERPRINT WAS COMPUTED TWO WAYS. Writing a plan hashed the findings,
   the profile AND the portfolio's shape; reading it back hashed the findings
   and the profile only. With any holdings at all the two could never match,
   so every plan read as "figures have moved" on the very next page load — and
   a stale plan covers no findings, so all of them came back underneath it.
   Found in v0.2.0: Rethink, reload, and the plan that had just been written
   said it described a position you no longer hold.

   THE ROUND TRIP IS WHAT IS ASSERTED, NOT EITHER HALF. Each half was correct
   about itself. The defect was that they disagreed, so the test writes the row
   the way `generateAdvice` does and reads it the way the page does.

   A real store and a unique user, because the read path walks the read model.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
const SOURCE = `staleness-${randomUUID().slice(0, 8)}`;
await scope.store.users.ensure({ name: "Staleness", email: "staleness-test@example.invalid" });

await ingest(scope, SOURCE, {
  accounts: [{ externalId: "depot", name: "Depot", kind: "brokerage", currency: "EUR", iban: null }],
  transactions: [],
  holdings: [{ accountExternalId: "depot", name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80",
    value: 60_000, shares: 500, costBasis: 60_000, marketValue: 72_000 }],
  warnings: [],
}, {});

const writePlan = async (inputsHash: string) => scope.store.advice.upsert({
  scope: "overview",
  payload: JSON.stringify({ headline: "h", actions: [], watchOut: [] }),
  inputsHash, model: "test", costUsd: 0, generatedAt: Math.floor(Date.now() / 1000),
});

test("A PLAN WRITTEN FROM THESE FIGURES READS AS CURRENT, with holdings in the portfolio", async () => {
  await writePlan(await promptHash(scope));
  const cached = await getCachedAdvice(scope);
  assert.ok(cached, "the plan did not read back");
  assert.equal(cached.stale, false,
    "a plan written a moment ago reads as stale — the write and read fingerprints disagree");
});

test("and it does read as stale once the portfolio's shape really changes", async () => {
  /* The other direction, or the fix could be "never stale". A second position
     is a different portfolio to review. */
  await writePlan(await promptHash(scope));
  await ingest(scope, SOURCE, {
    accounts: [{ externalId: "depot", name: "Depot", kind: "brokerage", currency: "EUR", iban: null }],
    transactions: [],
    holdings: [
      { accountExternalId: "depot", name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80",
        value: 60_000, shares: 500, costBasis: 60_000, marketValue: 72_000 },
      { accountExternalId: "depot", name: "Global Aggregate Bond", isin: "IE00BG47KH54",
        value: 20_000, shares: 4000, costBasis: 20_000, marketValue: 20_500 },
    ],
    warnings: [],
  }, {});
  const cached = await getCachedAdvice(scope);
  assert.equal(cached?.stale, true, "a new position did not mark the plan stale");
});

after(async () => {
  for (const a of await scope.store.accounts.list()) await scope.store.accounts.remove(a.id);
});
