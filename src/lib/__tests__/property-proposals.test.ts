import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { setSplits } from "@/db/allocations";
import {
  acceptInstalmentSeries, addCost, createProperty, dismissCostProposal, dismissedProposals,
  instalmentProposals, listProperties, restoreCostProposal,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   Proposals against a Property that already exists: instalment series, and
   the dismissals the reader keeps.

   NOTHING IS WRITTEN BY DETECTING. Statutory cost detection read the
   jurisdiction packs and left with them (#177); the instalment detector, the
   dismissals and the claims are core and stay here.

   A DISMISSAL IS A JUDGEMENT, AND JUDGEMENTS SURVIVE RE-RUNS. The reader looked
   at a charge and said it is not theirs. Detection running again must not argue
   with them — and taking it back has to be possible, because a decision the
   reader cannot find is one they cannot change.

   ASSERTED THROUGH THE REAL AGGREGATIONS where a claim is involved, not against
   the view. A suppression that is right in the query and missing from a consumer
   is still a wrong figure on a screen.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE GOES THROUGH THE PORT SINCE khipu-private#144, AND THIS IS THE FILE THAT
   MATTERS MOST FOR IT: the three reads khipu-private#144 added to the reporting port —
   `unclaimedAllocations`, `allocationsById` and `spareCharges` — have no other
   caller under test, so this is the only file that runs those `.sql` bodies
   against Postgres at all. ADR-0004 is explicit that the Postgres copy of a
   query "is verified by `test:pg` when it is remembered and by nothing when it
   is not".

   TWO TESTS LEFT THE FILE TO MAKE THAT POSSIBLE. Both asserted the other
   consequence of a claim — that the subscription detector stops offering a
   claimed charge — and `lib/subscriptions` still drives `scope.db`. They are in
   `./property-proposal-subscriptions.test.ts`, which says so. */
const USER = "b0b0b000-5555-4555-8555-555555555555";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "proposals@example.invalid" });

const account = (await scope.store.accounts.create({
  sourceKey: "prp-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

let seq = 0;
async function tx(amount: number, date: string, text: string) {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description: text, counterparty: text, externalId: `prp-${seq++}`,
  })).id;
}

async function property(name: string, countryCode = "DE") {
  return createProperty(scope, {
    name, countryCode, purchasePrice: 400_000, contractDate: "2026-01-15", currency: "EUR",
  });
}

const only = async (id: number) =>
  (await listProperties(scope)).find((p) => p.id === id)!;
const dismissedKeys = async (id: number) => (await dismissedProposals(scope, id)).map((d) => d.key);
/* A split's proposal key, as `proposalKey` spells it. */
const splitKeys = async (t: number) => (await scope.store.splits.list(t)).map((s) => `split:${s.id}`);

test("dismissing persists and is reversible, and writes no cost", async () => {
  const id = await property("Dismissed");
  const t = await tx(-800, "2026-02-08", "MAKLER PROVISION");
  const key = `tx:${t}`;

  await dismissCostProposal(scope, id, key);
  const listed = await dismissedProposals(scope, id);
  assert.ok(listed.some((d) => d.key === key), "findable, or the reader cannot change their mind");
  assert.equal(listed.find((d) => d.key === key)!.amount, 800);

  await restoreCostProposal(scope, id, key);
  assert.deepEqual((await dismissedProposals(scope, id)).filter((d) => d.key === key), [],
    "and the dismissal leaves no trace, so there is no third state to explain");

  assert.equal((await only(id)).costs.length, 0, "and none of that wrote a cost");
});

test("dismissing for one property says nothing about another", async () => {
  const a = await property("Mine");
  const b = await property("Also mine");
  const t = await tx(-640, "2026-02-09", "GRUNDBUCH AMTSGERICHT");
  const key = `tx:${t}`;

  await dismissCostProposal(scope, a, key);
  assert.ok((await dismissedKeys(a)).includes(key));
  assert.ok(!(await dismissedKeys(b)).includes(key), "the other property never made that judgement");
});

test("dismissing twice is not an error", async () => {
  const id = await property("Twice");
  const t = await tx(-500, "2026-02-10", "NOTAR ZWEIMAL");
  await dismissCostProposal(scope, id, `tx:${t}`);
  await dismissCostProposal(scope, id, `tx:${t}`);
  assert.equal((await dismissedProposals(scope, id)).length, 1, "one dismissal, not two rows");
});

test("the dismissed list is asked for by id, and copes with one kind of key alone", async () => {
  /* WRITTEN AGAINST THE FIX, NOT THE BUG. The first version read every allocation
     in the view and kept the handful whose keys it already knew; bounding the
     query by those ids introduced an `IN ()`, which is a syntax error whenever
     the reader has dismissed only whole transactions or only splits — in other
     words, almost always. Both one-sided cases are exercised here. */
  const id = await property("One-sided");
  const plain = await tx(-310, "2026-02-17", "NOTAR EINS");
  await dismissCostProposal(scope, id, `tx:${plain}`);
  assert.deepEqual(await dismissedKeys(id), [`tx:${plain}`], "transactions only");

  const parent = await tx(-1_400, "2026-02-18", "NOTAR ZWEI");
  await setSplits(scope, parent, [{ amount: -900, categoryId: null }, { amount: -500, categoryId: null }]);
  const [half] = await splitKeys(parent);
  await restoreCostProposal(scope, id, `tx:${plain}`);
  await dismissCostProposal(scope, id, half!);
  assert.deepEqual(await dismissedKeys(id), [half], "splits only");

  await dismissCostProposal(scope, id, `tx:${plain}`);
  assert.equal((await dismissedProposals(scope, id)).length, 2, "and both kinds together");
  assert.ok(
    (await dismissedProposals(scope, id)).every((d) => d.amount > 0 && d.description),
    "each carrying enough to recognise it by",
  );
});

/* ===========================================================================
   Instalment plans, detected from a run of payments.

   THE TICKET SAID THIS NEEDED A SECOND DETECTOR AND IT DID NOT — the premise
   that an indexed series is invisible to `detectSubscriptions` is measurably
   false, and the reason the reader's real series never appeared is that its
   charges sit in the `invest` bucket, which the spending scan excludes on
   purpose. The property scan has no bucket filter, so the rows arrive.
   ======================================================================== */

test("a run of rising payments is proposed as an instalment plan", async () => {
  const id = await property("Off-plan BR");
  /* An invented series of the usual shape: monthly on the 12th, rising a fraction of a per cent, one
     skipped month, and a balloon on the same day as a regular instalment. */
  for (const [date, amount] of [
    ["2026-01-12", 1_850.40], ["2026-02-12", 1_856.95], ["2026-04-10", 1_871.20],
    ["2026-05-12", 9_400.00], ["2026-05-12", 1_883.64], ["2026-06-12", 1_899.06],
  ] as Array<[string, number]>) {
    await tx(-amount, date, "EXEMPLO EMPREENDIMENTOS SPE LTDA");
  }

  const mine = (await instalmentProposals(scope, id)).filter((p) => /empreendimento/i.test(p.name));
  assert.equal(mine.length, 1, `one plan, got ${mine.length}`);
  assert.equal(mine[0]!.charges.length, 5, "five instalments");
  assert.deepEqual(mine[0]!.excluded.map((c) => c.amount), [9_400.00], "balloon named separately");
  assert.ok(mine[0]!.indexed);

  assert.equal((await only(id)).instalments.length, 0, "and detecting wrote nothing");
});

test("accepting writes an instalment plan, and the charges leave ordinary spending", async () => {
  const id = await property("Accept BR");
  for (const [date, amount] of [
    ["2026-01-20", 1_000], ["2026-02-20", 1_010], ["2026-03-20", 1_020], ["2026-04-20", 1_030],
  ] as Array<[string, number]>) {
    await tx(-amount, date, "CONSTRUTORA XYZ LTDA");
  }
  const [plan] = (await instalmentProposals(scope, id)).filter((p) => /construtora/i.test(p.name));
  assert.ok(plan);

  const written = await acceptInstalmentSeries(scope, id, plan!.key, "instalment");
  assert.equal(written.length, 4, "one instalment per detected charge");

  const p = await only(id);
  assert.equal(p.instalments.length, 4);
  assert.ok(p.instalments.every((i) => i.state === "paid"), "history, not a forecast");
  assert.ok(p.instalments.every((i) => i.transactionId != null), "each points at its charge");
  assert.equal(p.instalmentsOutstanding, 0, "nothing is owed by recording what was paid");
  assert.match(p.instalments[0]!.note ?? "", /Detected from 4 payments/);
  assert.match(p.instalments[0]!.note ?? "", /% a month/, "and the measured rate is evidence in the note");

  assert.equal(
    (await instalmentProposals(scope, id)).filter((s) => s.key === plan!.key).length, 0,
    "no longer proposed — the plan claimed the charges",
  );
});

test("a dismissed series stays dismissed, and the table is shared with costs", async () => {
  const id = await property("Dismiss series");
  for (const [date, amount] of [
    ["2026-01-05", 500], ["2026-02-05", 505], ["2026-03-05", 510], ["2026-04-05", 515],
  ] as Array<[string, number]>) {
    await tx(-amount, date, "BUILDER SPE LTDA");
  }
  const [plan] = (await instalmentProposals(scope, id)).filter((p) => /builder/i.test(p.name));
  assert.ok(plan);

  await dismissCostProposal(scope, id, plan!.key);
  assert.equal(
    (await instalmentProposals(scope, id)).filter((s) => s.key === plan!.key).length, 0,
    "gone, and it survives a re-run because it is a judgement",
  );
  /* WAS A VACUOUS ASSERTION — `length >= 0` is true of every array, and it was
     hiding a real bug: a series key resolves to no single allocation, so the
     dismissed list dropped it and the plan could never be brought back. */
  const listed = (await dismissedProposals(scope, id)).find((d) => d.key === plan!.key);
  assert.ok(listed, "a dismissed series is findable, or the reader cannot change their mind");
  assert.equal(listed!.kind, "series");
  assert.equal(listed!.date, null, "a run of payments has no single date");
  assert.ok(listed!.amount > 0, "and it carries enough to recognise it by");

  await restoreCostProposal(scope, id, plan!.key);
  assert.equal(
    (await instalmentProposals(scope, id)).filter((s) => s.key === plan!.key).length, 1, "back",
  );
});

test("accepting refuses a kind that is not an instalment kind", async () => {
  const id = await property("Bad kind");
  for (const [date, amount] of [
    ["2026-01-03", 300], ["2026-02-03", 303], ["2026-03-03", 306], ["2026-04-03", 309],
  ] as Array<[string, number]>) {
    await tx(-amount, date, "SPE QUATRO LTDA");
  }
  const [plan] = (await instalmentProposals(scope, id)).filter((p) => /quatro/i.test(p.name));
  await assert.rejects(
    () => acceptInstalmentSeries(scope, id, plan!.key, "notary" as never),
    /not an instalment kind/,
  );
  await assert.rejects(
    () => acceptInstalmentSeries(scope, id, "series:nope", "instalment"),
    /no longer being proposed/,
  );
  assert.equal((await only(id)).instalments.length, 0, "and neither wrote anything");
});

test("a split payment is one instalment, not two", async () => {
  /* Costs are proposed per allocation because a cost IS part of an invoice. A
     rhythm is a property of the payment that left the account, so splitting one
     instalment for bookkeeping must not invent a fortnightly cycle. */
  const id = await property("Split series");
  const ids: number[] = [];
  for (const [date, amount] of [
    ["2026-01-17", 900], ["2026-02-17", 909], ["2026-03-17", 918], ["2026-04-17", 927],
  ] as Array<[string, number]>) {
    ids.push(await tx(-amount, date, "SPE CINCO LTDA"));
  }
  await setSplits(scope, ids[0]!, [{ amount: -600, categoryId: null }, { amount: -300, categoryId: null }]);

  const [plan] = (await instalmentProposals(scope, id)).filter((p) => /cinco/i.test(p.name));
  assert.ok(plan, "still one plan");
  assert.equal(plan!.cycle, "monthly", "not fortnightly");
  assert.equal(plan!.charges.length, 4, "four payments, not five");
  assert.equal(plan!.charges[0]!.amount, 900, "and the split one is summed back to what left");
});

test("THE CLAIM COUNT IS A NUMBER, AND IT COUNTS PAYMENTS RATHER THAN CLAIMS", async () => {
  /* ADDED BY khipu-private#144 BECAUSE THE FIGURE HAD NO TEST THAT RUNS ON POSTGRES.
     `claimedTransactions` comes from `reports.claimCounts`, and the only
     assertion about it lived in `./property-claiming.test.ts`, which waits for
     the categories and subscriptions batches. So the Postgres copy of
     `claim-counts.sql` was executed by every property test and its ANSWER was
     checked by none.

     `count(distinct transaction_id)::int` IS TWO CLAIMS IN ONE EXPRESSION AND
     BOTH ARE ASSERTED HERE.

     DISTINCT: a German invoice split into two allocations can be two costs of
     one property, and the reader is being told how many PAYMENTS left their
     spending. Three claims over two payments is 2, not 3 — and without the
     `distinct` this reads 3, which is a sentence about money that is simply
     untrue.

     `::int`: `count` is `bigint` on Postgres and `pg` hands a `bigint` back as a
     STRING, so without the cast this figure is `"2"`. It is written into a Map
     and rendered into a sentence — `${p.claimedTransactions} transactions
     claimed` — which reads identically either way, and any arithmetic on it
     concatenates. ADR-0004 calls two adapters answering with different types
     the one thing a port exists to prevent. */
  const id = await property("Counted");
  const split = await tx(-5_000, "2026-03-01", "NOTAR KAUFVERTRAG UND GRUNDSCHULD");
  await setSplits(scope, split, [
    { amount: -3_000, categoryId: null }, { amount: -2_000, categoryId: null },
  ]);
  const halves = await scope.store.splits.list(split);
  assert.equal(halves.length, 2, "the fixture is a split invoice, or this proves nothing");

  const whole = await tx(-1_100, "2026-03-02", "GRUNDBUCH AMTSGERICHT");

  assert.equal((await only(id)).claimedTransactions, 0, "nothing is claimed yet");

  const claim = (kind: string, amount: number, transactionId: number, splitId: number | null) =>
    addCost(scope, { propertyId: id, kind, amount, paidOn: "2026-03-02", transactionId, splitId });
  await claim("notary", 3_000, split, halves[0]!.id);
  await claim("loan-security", 2_000, split, halves[1]!.id);
  await claim("registry", 1_100, whole, null);

  const counted = (await only(id)).claimedTransactions;
  assert.equal(typeof counted, "number", `the count arrived as a ${typeof counted}`);
  assert.equal(counted, 2, "two payments, three costs — one payment claimed twice counts once");
});
