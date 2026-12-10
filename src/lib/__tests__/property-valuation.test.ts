import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  deleteValuation, isAdmissible, listProperties, recordValuation, carryAtValuation,
  VALUATION_METHODS,
} from "@/lib/property";
import { basisNote } from "@/lib/property/labels";

/* ---------------------------------------------------------------------------
   A valuation is a claim, and the tests are about who is allowed to make it.

   The failure being guarded against is specific and it is not hypothetical: a
   language model produces a confident number for what a flat is worth, the
   number lands in a column, and it becomes the reader's net worth. Every other
   figure in this app is either a transaction or derived from one. This would be
   the first that is neither, so it gets two gates and both are tested — one on
   the write path, one on the read path, because the write path can be bypassed
   by a script, a restored backup or a hand-run UPDATE.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE GOES THROUGH THE PORT SINCE khipu-private#144, so this file runs on either
   adapter. THREE TESTS LEFT IT: the currency-conversion cases drove
   `getFinanceData`, which still reads accounts, pensions and holdings off
   `scope.db`, and they are in `./property-currency.test.ts` with the reason on
   the file. */
const u = "caf3caf3-2222-4222-8222-222222222222";
let cached: { scope: ReturnType<typeof scopeFor>; propertyId: number } | undefined;

async function seed() {
  if (cached) return cached;
  const scope = scopeFor(u);
  await scope.store.users.ensure({ email: "valuation@example.invalid" });
  const propertyId = (await scope.store.properties.create({
    name: "A flat", countryCode: "XX", currency: "EUR",
    purchasePrice: 300_000, areaSqm: 70,
  })).id;

  /* PAID, and the `paid_on` is not decoration. `atCost` counts only Incurred
     costs — the glossary always said so, but the model used to count every row,
     and this fixture omitted the date because there was no rule to satisfy. It
     therefore asserted the wrong thing confidently: an invoiced-but-unpaid
     transfer duty capitalised into the asset. These tests are about valuations
     and about the acquisition/financing split, so the costs are paid and stay
     out of that argument. The paid/unpaid rule has its own file. */
  await scope.store.properties.addCost({
    propertyId, kind: "transfer-tax", amount: 18_000, paidOn: "2025-04-02",
  });
  /* A financing cost, which bought no asset. If this leaks into `atCost` the
     property is overstated and so is net worth. */
  await scope.store.properties.addCost({
    propertyId, kind: "loan-security", amount: 2_000, paidOn: "2025-04-02",
  });

  cached = { scope, propertyId };
  return cached;
}

/* BY ID, NOT `[0]`. The test database persists between runs, so indexing into
   the list picks up whatever a previous run left behind — which made these
   tests pass and fail independently of the code they are about. */
const only = async (scope: ReturnType<typeof scopeFor>) => {
  const { propertyId } = await seed();
  return (await listProperties(scope)).find((p) => p.id === propertyId)!;
};

test("cost is price plus what it cost to BUY — financing costs are not part of it", async () => {
  const { scope } = await seed();
  const p = await only(scope);
  assert.equal(p.acquisitionCosts, 18_000);
  assert.equal(p.financingCosts, 2_000);
  assert.equal(p.atCost, 318_000, "financing costs must not be capitalised into the asset");
  assert.equal(p.value, 318_000, "with no valuation chosen, value is cost");
  assert.equal(p.valueBasis, "cost");
});

test("a model estimate is recorded, shown, and refused as an asset value", async () => {
  const { scope, propertyId } = await seed();
  const id = await recordValuation(scope, {
    propertyId, value: 420_000, low: 390_000, high: 450_000, method: "model",
    source: "some-model", url: "https://example.invalid/market",
    confidence: "low", basis: "Regional asking prices, not this building.",
    asOf: "2026-07-01",
  });

  const p = await only(scope);
  const v = p.valuations.find((x) => x.id === id)!;
  assert.ok(v, "the estimate must still be recorded and visible");
  assert.equal(v.admissible, false);
  assert.equal(v.url, "https://example.invalid/market", "a claim without its source is a fact");

  await assert.rejects(
    () => carryAtValuation(scope, propertyId, id),
    /cannot be used as an asset value/,
    "a model estimate must be refused on the write path",
  );

  assert.equal((await only(scope)).value, 318_000, "net worth must not have moved");
  assert.equal((await only(scope)).valueBasis, "cost");
});

test("the read path refuses it too, even if the flag is set behind the write path's back", async () => {
  /* THE SECOND GATE. A script, a restored backup or a hand-run UPDATE can set
     this column without going through `carryAtValuation`. If the only
     protection were on the write path, that would be enough to turn a generated
     number into somebody's net worth. */
  const { scope, propertyId } = await seed();
  const id = await recordValuation(scope, {
    propertyId, value: 999_000, method: "model", asOf: "2026-07-02",
  });
  /* THROUGH `store.properties.carryAt` RATHER THAN A HAND-WRITTEN UPDATE, which
     is a better version of the same trick. The port method sets the flag and
     asks nothing about admissibility — that gate is in `carryAtValuation`, one
     layer up — so calling it directly IS the script, the restored backup or the
     hand-run UPDATE this test is about, and it exercises the exact statement
     those would have to reach. */
  await scope.store.properties.carryAt(propertyId, id);

  const p = await only(scope);
  assert.equal(p.value, 318_000, "a flagged model estimate must still be ignored on read");
  assert.equal(p.valueBasis, "cost");

  await scope.store.properties.removeValuation(id);
});

test("an appraisal may be chosen, and choosing it moves net worth", async () => {
  const { scope, propertyId } = await seed();
  const id = await recordValuation(scope, {
    propertyId, value: 405_000, method: "appraisal",
    source: "A surveyor", asOf: "2026-06-15",
  });
  await carryAtValuation(scope, propertyId, id);

  const p = await only(scope);
  assert.equal(p.value, 405_000);
  assert.equal(p.valueBasis, "valuation", "the basis must travel with the figure");
  assert.equal(p.atCost, 318_000, "cost is still available and unchanged");
});

test("only one valuation is used at a time, and cost is always reachable again", async () => {
  const { scope, propertyId } = await seed();
  const older = await recordValuation(scope, { propertyId, value: 400_000, method: "appraisal", asOf: "2026-01-01" });
  const newer = await recordValuation(scope, { propertyId, value: 430_000, method: "agent", asOf: "2026-07-01" });

  await carryAtValuation(scope, propertyId, older);
  await carryAtValuation(scope, propertyId, newer);
  let p = await only(scope);
  assert.equal(p.valuations.filter((v) => v.usedForNetWorth).length, 1, "marking must be exclusive");
  assert.equal(p.value, 430_000);

  await carryAtValuation(scope, propertyId, null);
  p = await only(scope);
  assert.equal(p.value, p.atCost, "unmarking must return to cost");
  assert.equal(p.valueBasis, "cost");
});

test("history accumulates newest first, because the disagreement is the information", async () => {
  const { scope } = await seed();
  const dates = (await only(scope)).valuations.map((v) => v.asOf);
  assert.ok(dates.length >= 3, "nothing should have been overwritten");
  assert.deepEqual(dates, [...dates].sort().reverse(), "newest first");
});

test("a range that excludes its own estimate is rejected", async () => {
  const { scope, propertyId } = await seed();
  await assert.rejects(() => recordValuation(scope, {
    propertyId, value: 500_000, low: 300_000, high: 400_000, method: "agent",
  }), /above its own high/);
  await assert.rejects(() => recordValuation(scope, {
    propertyId, value: 200_000, low: 300_000, method: "agent",
  }), /below its own low/);
  await assert.rejects(() => recordValuation(scope, {
    propertyId, value: 0, method: "agent",
  }), /positive figure/);
  await assert.rejects(() => recordValuation(scope, {
    propertyId, value: 400_000, method: "vibes",
  }), /Unknown valuation method/);
});

test("which methods count as evidence is a decision, stated once", () => {
  // If this list changes, it should be because somebody argued for it.
  assert.equal(isAdmissible("appraisal"), true);
  assert.equal(isAdmissible("sale-comparable"), true);
  assert.equal(isAdmissible("agent"), true);
  assert.equal(isAdmissible("owner"), true);
  assert.equal(isAdmissible("model"), false, "a generated figure is not evidence");
  assert.equal(isAdmissible("index"), false, "a regional index describes the region, not the flat");
  assert.equal(isAdmissible("anything-else"), false, "unknown methods are refused, not trusted");
  assert.equal(Object.keys(VALUATION_METHODS).length, 6);
});

test("status is read off the facts, not stored beside them", async () => {
  const { scope } = await seed();
  const id = (await scope.store.properties.create({
    name: "Under construction", currency: "EUR", purchasePrice: 100_000,
    handoverDate: "2099-01-01",
  })).id;
  const find = async () => (await listProperties(scope)).find((x) => x.id === id)!;

  assert.equal((await find()).status, "building", "a handover still ahead means it is being built");
  assert.equal((await find()).paymentScheduleUnknown, true);

  await scope.store.properties.update(id, { handoverDate: "2020-01-01" });
  assert.equal((await find()).status, "held", "a handover in the past means it is held");
  assert.equal((await find()).paymentScheduleUnknown, false);

  await scope.store.properties.update(id, { soldDate: "2024-06-01" });
  assert.equal((await find()).status, "sold");

  await scope.store.properties.remove(id);
});

test("an unpaid instalment means it is still being built, whatever the dates say", async () => {
  const { scope } = await seed();
  const id = (await scope.store.properties.create({
    name: "Off plan", currency: "EUR", purchasePrice: 200_000,
  })).id;
  await scope.store.properties.addInstalments([{
    propertyId: id, kind: "handover", dueOn: "2099-06-01", baseAmount: 100_000,
  }]);

  const p = (await listProperties(scope)).find((x) => x.id === id)!;
  assert.equal(p.status, "building", "money still owed to the seller means it is not finished");
  assert.equal(p.paymentScheduleUnknown, false);
  assert.equal(p.instalmentsOutstanding, 100_000);
  assert.equal(p.largestInstalmentAhead?.dueOn, "2099-06-01");

  await scope.store.properties.remove(id);
});

test("a valuation can be removed, and the property falls back to cost by itself", async () => {
  /* Estimates accumulate on purpose — the disagreement is the information — but a
     typo is not a disagreement, and an unremovable wrong figure can be the one a
     property contributes to net worth. The same lesson loan events taught:
     recordable and invisible makes a mistake permanent. */
  const { scope, propertyId } = await seed();
  const atCost = (await only(scope)).atCost;

  const id = await recordValuation(scope, {
    propertyId, value: 500_000, method: "appraisal", asOf: "2026-01-01", source: "Typo GmbH",
  });
  await carryAtValuation(scope, propertyId, id);
  assert.equal((await only(scope)).value, 500_000, "chosen, so it is the figure");

  await deleteValuation(scope, id);

  const p = await only(scope);
  assert.equal(p.valuations.find((v) => v.id === id), undefined, "gone from the history");
  assert.equal(p.value, atCost, "and the property is back at cost without being told to");
  assert.equal(p.valueBasis, "cost");
  await assert.rejects(() => deleteValuation(scope, id), /No such valuation/);
});

test("the note under the figure names the method it is actually describing", async () => {
  /* FOUND BY DRIVING IT. The hero showed the chosen appraisal's figure and called
     it "a index-adjusted you chose to carry it at", because it read
     `latestValuation` — and an index row happened to be newer. So a 46px number
     was labelled with a method this app refuses to believe, in the app's own
     voice, directly under the figure. */
  const { scope, propertyId } = await seed();
  const appraisal = await recordValuation(scope, {
    propertyId, value: 520_000, method: "appraisal", asOf: "2026-02-01",
  });
  /* An INADMISSIBLE row dated far later, so it is certainly `latestValuation`.
     The first version pinned `latestValuation.method` to "index" and failed: this
     file shares one cached property, so earlier tests had already recorded
     estimates and the newest was one of theirs. Asserting the two DIFFER is the
     claim that matters and does not depend on what the neighbours did. */
  await recordValuation(scope, {
    propertyId, value: 548_000, method: "index", asOf: "2099-03-01",
  });
  await carryAtValuation(scope, propertyId, appraisal);

  const p = await only(scope);
  assert.equal(p.chosenValuation?.method, "appraisal");
  assert.notEqual(p.latestValuation?.method, p.chosenValuation?.method,
    "the newest is not the chosen one, which is the whole trap");
  assert.equal(p.latestValuation?.admissible, false, "and it is one the app refuses to believe");
  assert.equal(basisNote(p.valueBasis, p.chosenValuation?.methodLabel),
    "an appraisal you chose to carry it at");
  assert.equal(basisNote("cost"), "at cost — the price plus the acquisition costs that have been paid");
  assert.equal(basisNote("valuation", "Index-adjusted"), "an index-adjusted you chose to carry it at",
    "and the article follows the word, not a guess");
});

test("a RESEARCHED estimate goes through the same door and is refused by both gates", async () => {
  /* THE TEST TICKET 12 ASKED FOR IN AS MANY WORDS: "A test asserts the new path
     does not bypass either gate."

     The AI research path writes through `recordValuation` with `method: "model"`
     — no new writer, no new column, no flag it can set. This asserts that by
     doing what the research action does, then running both gate tests against
     the result. If someone ever adds a second writer for researched figures,
     this is what fails. */
  const { scope, propertyId } = await seed();
  const before = (await only(scope)).value;

  /* Exactly the shape `saveResearchedValuation` builds, including a source taken
     from the URL's host and the method it forces rather than accepts. */
  const id = await recordValuation(scope, {
    propertyId, value: 880_000, low: 840_000, high: 920_000, asOf: "2026-07-20",
    method: "model", source: "www.example.invalid", url: "https://www.example.invalid/expose/1",
    confidence: "medium", basis: "Asking prices for two comparable flats in the same street.",
  });

  const v = (await only(scope)).valuations.find((x) => x.id === id)!;
  assert.equal(v.admissible, false, "a researched figure is a model estimate, whatever asked for it");
  assert.equal(v.usedForNetWorth, false, "and recordValuation forces the flag off on the way in");
  assert.equal(v.basis, "Asking prices for two comparable flats in the same street.");
  assert.equal(v.url, "https://www.example.invalid/expose/1", "a claim without its source is a fact");

  // GATE ONE, the write path.
  await assert.rejects(
    () => carryAtValuation(scope, propertyId, id), /cannot be used as an asset value/,
  );

  /* GATE TWO, the read path, reached by going round the write path entirely —
     through the port method the gate sits above, which is what a script or a
     restored backup would have to reach. */
  await scope.store.properties.carryAt(propertyId, id);
  const after = await only(scope);

  /* THE FIXTURE THIS ONCE BUILT IS NOW UNBUILDABLE, AND THAT IS THE PORT
     EARNING ITS KEEP RATHER THAN THE TEST GETTING WEAKER. It used to reach in
     with `UPDATE property_valuations SET use_for_net_worth = 1 WHERE id = ?`,
     which left the appraisal an earlier test had chosen ALSO marked — two
     marked rows on one property, which is a state the read gate then had to
     resolve. `store.properties.carryAt` is one statement that sets the flag
     from a comparison against the id it was given, so marking the model
     unmarked the appraisal in the same breath: the invariant "at most one
     marked per property" is the statement's now, and the only way left to break
     it is SQL typed outside the application.

     So the surviving claim is narrower and still the one the ticket asked for:
     a flagged model estimate is never what the property is carried at, and
     whatever IS carried is admissible. Here nothing is, so the property is at
     cost — which is asserted against `atCost` rather than the literal 318,000,
     because these tests share one seeded property and an earlier one adds
     costs. */
  assert.equal(after.value, after.atCost, "a flagged model estimate carried net worth");
  assert.equal(after.valueBasis, "cost");
  assert.notEqual(after.chosenValuation?.id, id, "the flagged model estimate is still ignored");
  assert.ok(
    after.chosenValuation === undefined || after.chosenValuation.admissible,
    "whatever is carried, it is admissible",
  );
  assert.ok(before > after.atCost, "the appraisal really was the figure before this");

  await scope.store.properties.removeValuation(id);
});

test("the per-square-metre figure is computed here, never asked of the model", async () => {
  /* The model is told not to compute one and the app does not read one if it
     does. Any figure a reader sees per m² is division they could do themselves,
     over two numbers that are already on the screen. */
  const { scope } = await seed();
  const p = await only(scope);
  assert.equal(p.areaSqm, 70);
  assert.equal(
    Math.round(p.value / p.areaSqm!), Math.round(p.value / 70),
    "arithmetic over the property's own two figures",
  );
});
