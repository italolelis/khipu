import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { setSplits } from "@/db/allocations";
import { categoryStats, proposeBudgets } from "@/lib/categories";
import { mergedPeriods } from "@/db/rollup";
import { proposals } from "@/lib/subscriptions";
import { addCost, createProperty, deleteCost, listProperties } from "@/lib/property";

/* ---------------------------------------------------------------------------
   A Transaction a Property has taken as its own.

   THE WRONG NUMBER THIS FIXES IS LIVE. A transfer duty payment sits in a
   spending category and gets averaged into a typical month, so the run rate
   reports a five-figure month the reader never had. It bought an asset; it was
   not consumed.

   TWO CONSEQUENCES FROM ONE CLAIM. The money leaves the spending run rate, and
   the subscription detector stops offering it as a recurring commitment. Both
   read `claimed_by_kind` off `transaction_allocations`, so there is one
   rule rather than three copies of it — and these tests assert through the real
   aggregations rather than against the view, because a filter that is right in
   the view and missing from a consumer is still a wrong figure on a screen.

   THE PARTLY-CLAIMED CASE IS THE INTERESTING ONE. A German notary invoice bills
   the purchase deed and the lender's charge together; a Brazilian transfer is
   part instalment and part saving. Claiming half a charge must remove exactly
   that half — and the detector must still see ONE charge for the remainder,
   because it clusters on (merchant, price) and two smaller rows would invent a
   price plateau that never existed.

   khipu-private#144 LEFT THIS FILE ON `scripts/pg-pending.txt` AND DID NOT SPLIT IT, for the
   reason recorded here at the time: every test asserts through a CONSUMER of the
   claim — `categoryStats`, `proposeBudgets`, `mergedPeriods` and the subscription
   detector — and three of those four still drove `scope.db`. That is no longer
   true. The categories and subscriptions batches referred to above have since
   landed (`src/lib/categories.ts`, `src/db/rollup.ts` and
   `src/lib/subscriptions/index.ts` are all on `scope.store` now), so the only
   thing left on `scope.db` was this file's OWN fixtures — building the family of
   accounts, categories, transactions, splits, instalments, costs and
   subscriptions the assertions above then read back through those consumers.
   Every fixture below now goes through `scope.store`, and not one assertion
   changed: the claim is still read through `categoryStats`, `proposeBudgets`,
   `mergedPeriods` and `proposals`, exactly as before.
--------------------------------------------------------------------------- */

const USER = "c1a1a100-1234-4234-8234-123412341234";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "claiming@example.invalid" });

const account = (await scope.store.accounts.create({
  sourceKey: "clm-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

async function category(name: string, slug: string, bucket: string, order: number) {
  return (await scope.store.categories.create({ name, slug, bucket, sortOrder: order })).id;
}
const duty = await category("Property duty", "clm-duty", "variable", 1);
const groceries = await category("Groceries", "clm-groceries", "variable", 2);

let seq = 0;
async function tx(amount: number, date: string, categoryId: string | null, description = "Finanzamt") {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description, counterparty: description, externalId: `clm-${seq++}`, categoryId,
  })).id;
}

const property = await createProperty(scope, {
  name: "Wohnung", countryCode: "DE", purchasePrice: 400_000, contractDate: "2025-01-15",
});

/**
 * What `categoryStats` reports for one category.
 *
 * ASSERTED ON `high`, NOT `typical`, and finding out why was instructive:
 * `typical` is a TRIMMED mean that already drops the largest month, so a single
 * transfer duty never reached it and the first version of this test compared 400
 * against 400 and failed. The figures a duty really did corrupt are the ones
 * nothing trims — the worst month, and every bucket total in the rollup.
 */
const stats = async (categoryId: string) =>
  (await categoryStats(scope)).find((c) => c.categoryId === categoryId);

/** Total spend across every merged month, which is what the rollup feeds. */
const rollupSpend = async () => (await mergedPeriods(scope))
  .flatMap((p) => p.lines)
  .filter((l) => l.categoryId === duty)
  .reduce((n, l) => n + l.amount, 0);

test("a claimed transaction leaves the spending run rate", async () => {
  /* Four months so the trimmed mean has something to trim, then a fifth month
     carrying a transfer duty twenty times the size of anything else. */
  for (const m of ["01", "02", "03", "04"]) await tx(-400, `2025-${m}-05`, duty, "Hausverwaltung");
  const big = await tx(-24_000, "2025-05-05", duty, "Finanzamt Grunderwerbsteuer");

  const before = (await stats(duty))!;
  const inRollupBefore = await rollupSpend();
  assert.equal(before.high, 24_000, "the worst month IS the duty, to begin with");
  assert.ok(inRollupBefore >= 24_000, "and it is in the rollup");

  await addCost(scope, {
    propertyId: property, kind: "transfer-tax", amount: 24_000,
    paidOn: "2025-05-05", transactionId: big,
  });

  const after = (await stats(duty))!;
  assert.equal(after.high, 400, `the worst month is now an ordinary one: ${after.high}`);
  assert.equal(after.months, before.months - 1, "and that month has no spending left in it");
  assert.equal(
    await rollupSpend(), inRollupBefore - 24_000,
    "the rollup drops exactly the claimed amount",
  );
});

test("a proposed budget does not include what a property bought", async () => {
  /* Not named in the ticket, but it answers the same question as the typical
     month and would have been wrong in exactly the same way — a budget proposed
     from a five-figure duty payment is a budget nobody can keep. */
  const proposed = (await proposeBudgets(scope)).find((b) => b.categoryId === duty);
  assert.ok(proposed, "the category still has history");
  assert.ok(proposed!.monthly < 1_000, `a duty must not set the budget: ${proposed!.monthly}`);
});

test("deleting the cost releases the transaction back into the run rate", async () => {
  /* The baseline is taken BEFORE the transaction exists. The first version took it
     after, then asserted the total was unchanged by claiming — which is only true
     if claiming does nothing, so it failed for the right reason and I had written
     the wrong expectation. */
  const baseline = await rollupSpend();
  const id = await tx(-9_000, "2025-06-05", duty, "Notariat");
  assert.equal(await rollupSpend(), baseline + 9_000, "in, to begin with");

  const cost = await addCost(scope, {
    propertyId: property, kind: "notary", amount: 9_000,
    paidOn: "2025-06-05", transactionId: id,
  });
  assert.equal(await rollupSpend(), baseline, "claimed, so out");

  await deleteCost(scope, cost);
  assert.equal(await rollupSpend(), baseline + 9_000, "released, because the claim was derived");
});

test("a partly-claimed split contributes only its unclaimed remainder", async () => {
  /* The German notary invoice: one payment, two purposes. Claiming the
     acquisition half must remove that half and leave the rest in spending. */
  const id = await tx(-3_000, "2025-07-05", null, "Notariat Kaufvertrag");
  await setSplits(scope, id, [
    { categoryId: duty, amount: -2_000, note: "Kaufvertrag" },
    { categoryId: groceries, amount: -1_000, note: "not property" },
  ]);
  const [deed] = await scope.store.splits.list(id);

  const dutyBefore = await rollupSpend();
  await addCost(scope, {
    propertyId: property, kind: "notary", amount: 2_000,
    paidOn: "2025-07-05", transactionId: id, splitId: deed!.id,
  });

  assert.equal(await rollupSpend(), dutyBefore - 2_000, "the claimed half goes");
  const groceryTotal = (await mergedPeriods(scope)).flatMap((p) => p.lines)
    .filter((l) => l.categoryId === groceries)
    .reduce((n, l) => n + l.amount, 0);
  assert.ok(groceryTotal >= 1_000, "and the unclaimed half stays exactly where it was");
});

test("the property says how many transactions it has claimed", async () => {
  /* Visible rather than an invisible subtraction: a reader whose run rate just
     dropped is owed an explanation on the thing that caused it.

     COUNTED RELATIVE TO ITSELF, not against a magic number. The first version
     asserted `>= 3` and failed because an earlier test in this file had released
     one of its claims — a test that depends on how many of its neighbours ran is
     a test that will break for a reason that is not a bug. */
  const count = async () =>
    (await listProperties(scope)).find((x) => x.id === property)!.claimedTransactions;
  const before = await count();

  const a = await tx(-500, "2025-08-05", duty, "Gutachter");
  const b = await tx(-600, "2025-09-05", duty, "Amtsgericht");
  const one = await addCost(scope, {
    propertyId: property, kind: "survey", amount: 500, paidOn: "2025-08-05", transactionId: a,
  });
  await addCost(scope, {
    propertyId: property, kind: "registry", amount: 600, paidOn: "2025-09-05", transactionId: b,
  });
  assert.equal(await count(), before + 2, "two more claims, two more counted");

  await deleteCost(scope, one);
  assert.equal(await count(), before + 1, "and releasing one lowers it, because it is derived");
});

/* ---------------------------------------------------------------------------
   The detector, which is the other half of the same claim.
--------------------------------------------------------------------------- */

const other = "c1a1a101-5678-4678-8678-567856785678";
const sub = scopeFor(other);
await sub.store.users.ensure({ email: "claiming2@example.invalid" });
const subAccount = (await sub.store.accounts.create({
  sourceKey: "clm2-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;
const subProperty = await createProperty(sub, {
  name: "Apartamento", countryCode: "BR", purchasePrice: 900_000, contractDate: "2024-01-15",
  currency: "BRL",
});

let subSeq = 0;
async function monthly(amount: number, months: string[], description: string) {
  const ids: number[] = [];
  for (const m of months) {
    ids.push((await sub.store.transactions.create({
      accountId: subAccount, date: `${m}-10`, amount, currency: "EUR",
      description, counterparty: description, externalId: `clm2-${subSeq++}`,
    })).id);
  }
  return ids;
}

const MONTHS = ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06"];

let construtoraIds: number[] = [];

test("a rhythmic series is proposed as a subscription to begin with", async () => {
  construtoraIds = await monthly(-1_400, MONTHS, "Construtora Alfa");
  const { active, ended } = await proposals(sub, "2025-07-01");
  const found = [...active, ...ended]
    .find((p) => p.name.toLowerCase().includes("construtora"));
  assert.ok(found, "six equal monthly charges look exactly like a subscription");
  assert.equal(found!.amount, 1_400);
});

test("claiming the charges stops the detector proposing them", async () => {
  /* THE IDS CAME FROM THE PREVIOUS TEST'S OWN FIXTURE, not a re-query by
     description. A `db.select().all()` scan across every user's rows had no
     equivalent on `scope.store` — `TransactionWrites.list` filters by account
     and limit, not by description — and inventing one for a single fixture read
     would be exactly the port method `src/domain/store.ts` warns against, whose
     only caller is a test. Capturing what the previous test created says the
     same thing without it. */
  await sub.store.properties.addInstalments(construtoraIds.map((id) => ({
    propertyId: subProperty, kind: "instalment",
    dueOn: "2025-01-10", baseAmount: 1_400, paidOn: "2025-01-10", paidAmount: 1_400,
    transactionId: id,
  })));

  const { active, ended } = await proposals(sub, "2025-07-01");
  const found = [...active, ...ended]
    .find((p) => p.name.toLowerCase().includes("construtora"));
  assert.equal(found, undefined, "it bought an asset; it is not a subscription");
});

test("a partly-claimed charge is ONE charge for its remainder, not two smaller ones", async () => {
  /* THE REASON DETECTION KEEPS THE TRANSACTION AS ITS GRAIN. The detector
     clusters on (merchant, price). Reading allocations directly would turn one
     R$1,250 payment into a R$350 row and a R$900 row — two price plateaus that
     never existed, and a series that looks like two subscriptions. Summing the
     unclaimed allocations back to the parent keeps one charge, at the honest
     remaining amount. */
  const cat = (await sub.store.categories.create({
    name: "Caixinha", slug: "clm2-caixinha", bucket: "variable", sortOrder: 1,
  })).id;

  const ids = await monthly(-1_250, MONTHS, "Wise Transfer");
  for (const id of ids) {
    await setSplits(sub, id, [
      { categoryId: null, amount: -350, note: "property half" },
      { categoryId: cat, amount: -900, note: "saving" },
    ]);
    const [propertyHalf] = await sub.store.splits.list(id);
    /* A COST, NOT AN INSTALMENT, and that is a schema limit rather than a choice:
       `property_costs` has `split_id` and `property_instalments` does not, so only
       a cost can claim part of a payment. The roadmap's own example needs the
       other one — "part of one transfer is a monthly property instalment and the rest goes into a savings pot"
       is one transfer — so an instalment plan paid out of a mixed transfer cannot
       be split-claimed yet. Recorded on the ticket rather than widened here. */
    await sub.store.properties.addCost({
      propertyId: subProperty, kind: "repair", amount: 350,
      paidOn: "2025-01-10", transactionId: id, splitId: propertyHalf!.id,
    });
  }

  const foundWise = await proposals(sub, "2025-07-01");
  const found = [...foundWise.active, ...foundWise.ended]
    .find((p) => p.name.toLowerCase().includes("wise"));
  assert.ok(found, "the unclaimed remainder is still a rhythm worth proposing");
  assert.equal(found!.amount, 900, "one charge at the remainder, not 1,250 and not two rows");
});

test("a claim outranks a subscription the charge is already attached to", async () => {
  /* Both could apply; the claim wins for detection and for the run rate, because
     the money bought an asset. The subscription row itself is left alone — its
     own committed forecast is a separate feature and not this ticket's to change. */
  const ids = await monthly(-99, MONTHS, "Servico Recorrente");
  const subscription = (await sub.store.subscriptions.create({
    name: "Servico Recorrente", matchKey: "servico|EUR|99.00",
    amount: 99, currency: "EUR", cycle: "monthly", status: "active",
  })).id;
  // `attachToSubscription` is the port's write for this, and it sets exactly
  // the one column the raw update did — see `TransactionWrites.attachToSubscription`.
  await sub.store.transactions.attachToSubscription(subscription, ids);

  /* Measured across the claim, not against a whole-user total. The first version
     compared this series against every line the reader has, which is a comparison
     that says nothing. */
  const spend = async () => (await mergedPeriods(sub)).flatMap((p) => p.lines)
    .reduce((n, l) => n + l.amount, 0);
  const attachedButUnclaimed = await spend();

  for (const id of ids) {
    await sub.store.properties.addCost({
      propertyId: subProperty, kind: "repair", amount: 99,
      paidOn: "2025-01-10", transactionId: id,
    });
  }

  const foundServico = await proposals(sub, "2025-07-01");
  const found = [...foundServico.active, ...foundServico.ended]
    .find((p) => p.name.toLowerCase().includes("servico"));
  assert.equal(found, undefined, "claimed, so not offered again");
  assert.ok(
    await sub.store.subscriptions.findByMatchKey("servico|EUR|99.00"),
    "and the subscription row is untouched",
  );

  /* THE ASSERTION ABOVE PROVES NOTHING ABOUT THE CLAIM, and a mutation test said
     so: `proposals` already suppresses a charge that most of whose transactions
     are attached to a subscription, so deleting the claim filter left this test
     green. What the claim has to add is the RUN RATE, which attachment does not
     touch at all — a subscription charge is still spending. So that is what is
     asserted here. */
  assert.equal(
    await spend(), attachedButUnclaimed - 99 * MONTHS.length,
    "attachment alone left them in spending; claiming is what removed them",
  );
});

test("deleting the cost releases the transaction back into the DETECTOR too", async () => {
  /* The criterion says "back into both" and only the run rate was pinned. The code
     path is the same derived claim, but half an acceptance criterion asserted is
     half a criterion. */
  const ids = await monthly(-77, MONTHS, "Servico Solto");
  const costs = await Promise.all(ids.map((id) => addCost(sub, {
    propertyId: subProperty, kind: "repair", amount: 77,
    paidOn: "2025-01-10", transactionId: id,
  })));

  const beforeDelete = await proposals(sub, "2025-07-01");
  const gone = [...beforeDelete.active, ...beforeDelete.ended]
    .find((p) => p.name.toLowerCase().includes("solto"));
  assert.equal(gone, undefined, "claimed, so not proposed");

  for (const c of costs) await deleteCost(sub, c);

  const afterDelete = await proposals(sub, "2025-07-01");
  const back = [...afterDelete.active, ...afterDelete.ended]
    .find((p) => p.name.toLowerCase().includes("solto"));
  assert.ok(back, "released, so proposed again");
  assert.equal(back!.amount, 77);
});

test("a split payment with NOTHING claimed is still one charge at its full amount", async () => {
  /* THE CASE THAT ACTUALLY PINS "SUM BACK TO THE PARENT", and a mutation test
     found that the previous one did not. Where one half IS claimed, the claim
     filter leaves a single row and reading allocations directly gives the same
     answer as summing them — so that test passed with the grouping removed.

     A split with neither part claimed is the discriminator. Summed, it is one
     charge of 1,100 a month. Read as allocations it is a 300 series AND an 800
     series: two subscriptions that do not exist, from one payment. It also guards
     a regression, because before this ticket the query read the transactions table
     and got the parent amount for free. */
  const ids = await monthly(-1_100, MONTHS, "Supermercado Beta");
  const cat = (await sub.store.categories.create({
    name: "Presentes", slug: "clm2-presentes", bucket: "variable", sortOrder: 9,
  })).id;
  for (const id of ids) {
    await setSplits(sub, id, [
      { categoryId: null, amount: -300, note: "groceries" },
      { categoryId: cat, amount: -800, note: "a present" },
    ]);
  }

  const foundBeta = await proposals(sub, "2025-07-01");
  const found = [...foundBeta.active, ...foundBeta.ended]
    .filter((p) => p.name.toLowerCase().includes("supermercado"));
  assert.equal(found.length, 1, `one charge, not one per split part: got ${found.length}`);
  assert.equal(found[0]!.amount, 1_100, "at the parent's amount");
});
