import assert from "node:assert/strict";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { proposals as subscriptionProposals } from "@/lib/subscriptions";
import {
  acceptCostProposal, acceptInstalmentSeries, costProposals, createProperty,
  instalmentProposals,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   The three proposal assertions that reach into modules khipu-private#144 does not own.

   THEY WERE SPLIT OUT SO THAT `./property-proposals.test.ts` COULD RUN ON
   POSTGRES WHILE THESE THREE WAITED ON TWO MODULES THIS TICKET DOES NOT OWN.
   That file drives `unclaimedAllocations`, `allocationsById` and `spareCharges`
   — the three reads khipu-private#144 added to the reporting port — and it is not itself on
   `scripts/pg-pending.txt`; splitting these three out is what let it stay off.

   WHAT BLOCKED EACH ONE, AND WHY THAT IS NOW FALSE:

     * two of them assert the OTHER consequence of a claim — that the
       subscription detector stops offering a claimed charge. `lib/subscriptions`
       (`src/lib/subscriptions/index.ts`) is on `scope.store` now; there is no
       `scope.db` left in it.

     * the third needs a `securities` row, because `transactions.security_id` is
       a foreign key and the assertion is that a trade is never proposed as a
       property cost. `securities` joined the global port (`GlobalScope.shared
       .securities`, in `src/domain/global.ts`) with the price-sync batch, so
       `upsert` is reachable from a test without `scope.db` too.

   SO THE FIXTURES BELOW ARE ON `scope.store`, LIKE THEIR NEIGHBOUR. The file
   stays separate rather than being folded back — moving tests between files is
   a bigger change than migrating their fixtures, and is left for whoever next
   touches this area to do deliberately rather than as a side effect of a
   Postgres migration.
--------------------------------------------------------------------------- */

const USER = "b0b0b001-5555-4555-8555-555555555556";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "proposals-neighbours@example.invalid" });

const account = (await scope.store.accounts.create({
  sourceKey: "prpn-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

let seq = 0;
async function tx(amount: number, date: string, text: string) {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description: text, counterparty: text, externalId: `prpn-${seq++}`,
  })).id;
}

function property(name: string, countryCode = "DE") {
  return createProperty(scope, {
    name, countryCode, purchasePrice: 400_000, contractDate: "2026-01-15", currency: "EUR",
  });
}

const keysFor = async (id: number) => (await costProposals(scope, id)).map((p) => p.key);

test("a claimed charge stops being a subscription candidate too", async () => {
  /* One claim, two consequences. Asserted through the subscription detector
     rather than the view, because that is the screen the reader would see it on. */
  const id = await property("Claimed");
  const dates = ["2026-01-14", "2026-02-14", "2026-03-14", "2026-04-14"];
  const ids: number[] = [];
  for (const d of dates) ids.push(await tx(-119, d, "NOTAR ABO GMBH"));

  for (const t of ids) await acceptCostProposal(scope, id, `tx:${t}`, "notary");

  const { active, ended } = await subscriptionProposals(scope);
  const named = [...active, ...ended].filter((c) => /NOTAR ABO/i.test(c.name));
  assert.deepEqual(named, [], "a property took these, so they are not a subscription");
});

test("a securities purchase is never proposed, however it is worded", async () => {
  /* WRITTEN BECAUSE A MUTATION SURVIVED. Removing `security_id IS NULL` from the
     scan changed no test, so the filter was undefended. A fund purchase bought
     an asset already counted in the portfolio; counting it again as a property
     cost would put the same money on the balance sheet twice. */
  await globalScope().shared.securities.upsert({
    id: "sym:NOTARFUND", isin: null, name: "Notar Immobilien ETF", assetClass: null,
  });
  const id = await property("Securities");
  const t = (await scope.store.transactions.create({
    accountId: account, date: "2026-02-15", amount: -7_000, currency: "EUR",
    description: "KAUF NOTAR IMMOBILIEN ETF", counterparty: "NOTAR FONDS",
    externalId: `prpn-sec-${seq++}`, securityId: "sym:NOTARFUND",
  })).id;

  assert.ok(!(await keysFor(id)).includes(`tx:${t}`), "it is a holding, not a cost");
});

test("an accepted series stops being a subscription candidate", async () => {
  /* One claim, two consequences, asserted through the detector the reader would
     otherwise see it on. */
  const id = await property("Claimed series");
  for (const [date, amount] of [
    ["2026-01-08", 800], ["2026-02-08", 808], ["2026-03-08", 816], ["2026-04-08", 824],
  ] as Array<[string, number]>) {
    await tx(-amount, date, "INCORPORADORA ABC");
  }
  const [plan] = (await instalmentProposals(scope, id))
    .filter((p) => /incorporadora/i.test(p.name));
  await acceptInstalmentSeries(scope, id, plan!.key, "instalment");

  const { active, ended } = await subscriptionProposals(scope);
  assert.deepEqual(
    [...active, ...ended].filter((c) => /INCORPORADORA/i.test(c.name)), [],
    "a property took these, so they are not a subscription",
  );
});
