import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  createProperty, deleteProperty, listProperties, updateProperty,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   Getting a purchase into the file.

   THE FORM IS FOUR FIELDS, and that is the whole design decision under test.
   The subscriptions work already paid for this lesson: the first terms form had
   eighteen fields, which is a form nobody finishes, so the feature would have
   shipped empty. A property has thirty-odd things worth knowing and four that
   must be true before any of the rest can be attached to anything — a name, a
   country, what was paid, and the date it was contracted.

   So the tests here are mostly about what is NOT required, and about the three
   things that are refused because a wrong one is worse than an absent one: a
   price that is not a number, a date that is not a date, and a status somebody
   typed instead of the app deriving.

   Everything derived is asserted through `listProperties`, not by reading the
   row back — the read model is what the screens see, and a figure that is right
   in the table and wrong on the way out is still wrong.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE AND EVERY ROW READ-BACK GOES THROUGH THE PORT SINCE khipu-private#144,
   which is what lets this file run on either adapter. The four direct writes and
   four direct reads it used to hold were all the SQLite query builder, and the
   one that could not simply be awaited was a `PRAGMA table_info` — see the
   status test for what replaced it. */
const USER = "e07a1000-8888-4888-8888-888888888888";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "entry@example.invalid" });

/** BY ID, never by index — the test database is shared with every other file. */
const only = async (id: number) =>
  (await listProperties(scope)).find((p) => p.id === id)!;

const FOUR = {
  name: "Wohnung Berlin",
  countryCode: "DE",
  purchasePrice: 420_000,
  contractDate: "2025-03-14",
};

test("four fields are enough to create a property", async () => {
  const id = await createProperty(scope, FOUR);
  const p = await only(id);

  assert.equal(p.name, "Wohnung Berlin");
  assert.equal(p.countryCode, "DE");
  assert.equal(p.purchasePrice, 420_000);
  assert.equal(p.contractDate, "2025-03-14");
});

test("everything else is optional, and absent rather than invented", async () => {
  const id = await createProperty(scope, { ...FOUR, name: "Minimal" });
  const p = await only(id);

  assert.equal(p.address, null);
  assert.equal(p.region, null);
  assert.equal(p.areaSqm, null);
  assert.equal(p.handoverDate, null);
  /* No costs, no loans, no instalments — so `atCost` is the price alone and the
     property reads as incomplete. That is correct: `atCost` counts only what has
     been paid, and nothing has. */
  assert.equal(p.atCost, 420_000);
  assert.equal(p.debt, 0);
  assert.deepEqual(p.loans, []);
  assert.deepEqual(p.valuations, []);
});

test("the currency defaults from the country and stays overridable", async () => {
  const de = await only(await createProperty(scope, { ...FOUR, name: "Defaulted" }));
  assert.equal(de.currency, "EUR");

  const br = await only(await createProperty(scope, {
    ...FOUR, name: "São Paulo", countryCode: "BR", contractDate: "2024-11-02",
  }));
  assert.equal(br.currency, "BRL", "the pack knows what it is bought in");

  const odd = await only(await createProperty(scope, {
    ...FOUR, name: "Paid in dollars", countryCode: "BR", currency: "USD",
  }));
  assert.equal(odd.currency, "USD", "and an override wins, because purchases are strange");
});

test("a country with no pack still creates a property", async () => {
  /* Silence is about FIGURES, never structure. Britain has no property pack on
     purpose, and the entry path must not care. */
  const p = await only(await createProperty(scope, {
    ...FOUR, name: "Flat in London", countryCode: "GB",
  }));
  assert.equal(p.countryCode, "GB");
  assert.equal(p.atCost, 420_000);
});

test("a price that is not a positive number is refused, in words", async () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () => createProperty(scope, { ...FOUR, purchasePrice: bad }),
      (e: Error) => /price/i.test(e.message) && e.message.endsWith("."),
      `expected ${bad} to be refused with a sentence`,
    );
  }
});

test("a date that is not a date is refused, naming which one", async () => {
  await assert.rejects(
    () => createProperty(scope, { ...FOUR, contractDate: "14/03/2025" }),
    (e: Error) => /contract/i.test(e.message),
  );
  await assert.rejects(
    () => createProperty(scope, { ...FOUR, contractDate: "2025-02-31" }),
    (e: Error) => /contract/i.test(e.message),
    "a day that does not exist is not a date either",
  );
  await assert.rejects(
    () => createProperty(scope, { ...FOUR, handoverDate: "soon" }),
    (e: Error) => /handover/i.test(e.message),
  );
});

test("a country is one of the four, and an unset one is refused", async () => {
  /* The form's own placeholder submits an empty string. Unchecked, it fell
     through to null and produced a property in no jurisdiction: no local names,
     no regions, no suggested costs, and a currency quietly taken from the
     neutral pack. A property is somewhere. */
  await assert.rejects(() => createProperty(scope, { ...FOUR, countryCode: "" }), /country/i);
  await assert.rejects(() => createProperty(scope, { ...FOUR, countryCode: "   " }), /country/i);
  await assert.rejects(
    async () => updateProperty(scope, await createProperty(scope, FOUR), { countryCode: "" }),
    /country/i,
  );
});

test("a name that is only whitespace is refused", async () => {
  await assert.rejects(() => createProperty(scope, { ...FOUR, name: "   " }), /name/i);
});

test("contract, completion and handover are three separate dates", async () => {
  /* On an off-plan purchase these can be years apart, and the holding-period
     clock runs from the contract rather than either of the others. Collapsing
     them would put the German ten-year rule on the wrong date by that gap. */
  const id = await createProperty(scope, {
    ...FOUR, name: "Off-plan",
    contractDate: "2023-06-01", completionDate: "2026-09-30", handoverDate: "2026-11-15",
  });
  /* READ BACK THROUGH THE PORT, which is also a narrower claim than the
     `WHERE id = ?` this replaced: `find` carries the tenancy predicate, so a row
     belonging to somebody else would come back undefined rather than be
     asserted about. */
  const row = (await scope.store.properties.find(id))!;
  assert.equal(row.contractDate, "2023-06-01");
  assert.equal(row.completionDate, "2026-09-30");
  assert.equal(row.handoverDate, "2026-11-15");
});

test("status is derived from the dates and cannot be set", async () => {
  /* The column was dropped for this reason: stored beside the dates it drifts
     the first time somebody records the handover and forgets the dropdown, and
     the flat claims to be under construction while it collects rent.

     ASKED OF THE ROW THE ADAPTER RETURNS, WHERE THIS USED TO BE A
     `PRAGMA table_info`. The pragma was the one line in this file that could not
     be awaited into working on Postgres — it is not SQL that server has — and
     the replacement is a better assertion rather than a weaker one. The
     repository selects every column of the table, so a `status` key on the row
     would mean a `status` column on whichever database is configured. The pragma
     could only ever have answered for SQLite. */
  const stored = (await scope.store.properties.find(
    await createProperty(scope, { ...FOUR, name: "Nowhere to store it" }),
  ))!;
  assert.ok(!("status" in stored), "there is nowhere to store it");

  const future = await only(await createProperty(scope, {
    ...FOUR, name: "Still building", handoverDate: "2099-01-01",
  }));
  assert.equal(future.status, "building");

  const past = await only(await createProperty(scope, {
    ...FOUR, name: "Handed over", handoverDate: "2020-01-01",
  }));
  assert.equal(past.status, "held");

  // Handing it over is recording a date, not choosing a status.
  await updateProperty(scope, future.id, { handoverDate: "2020-01-01" });
  assert.equal((await only(future.id)).status, "held");
});

test("selling is a date and a price, and it shows in the status", async () => {
  const id = await createProperty(scope, { ...FOUR, name: "Sold one" });
  await updateProperty(scope, id, { soldDate: "2026-01-31", soldPrice: 500_000 });
  assert.equal((await only(id)).status, "sold");
});

test("area is recordable, because reliefs are capped per square metre", async () => {
  const p = await only(await createProperty(scope, { ...FOUR, name: "Measured", areaSqm: 78.5 }));
  assert.equal(p.areaSqm, 78.5);
  await assert.rejects(
    () => createProperty(scope, { ...FOUR, name: "Negative", areaSqm: -1 }), /area/i,
  );
});

test("editing changes only what it was given", async () => {
  const id = await createProperty(scope, {
    ...FOUR, name: "Before", address: "Somewhere", areaSqm: 60,
  });
  await updateProperty(scope, id, { name: "After" });
  const p = await only(id);
  assert.equal(p.name, "After");
  assert.equal(p.address, "Somewhere", "an untouched field stays");
  assert.equal(p.areaSqm, 60);
  assert.equal(p.purchasePrice, 420_000);
});

test("editing validates what creating validates", async () => {
  const id = await createProperty(scope, { ...FOUR, name: "Guarded" });
  await assert.rejects(() => updateProperty(scope, id, { purchasePrice: -5 }), /price/i);
  await assert.rejects(() => updateProperty(scope, id, { contractDate: "nope" }), /contract/i);
  assert.equal((await only(id)).purchasePrice, 420_000, "and nothing changed");
});

test("deleting takes its costs and instalments with it", async () => {
  const id = await createProperty(scope, { ...FOUR, name: "Doomed" });
  await scope.store.properties.addCost({
    propertyId: id, kind: "notary", amount: 3_000, paidOn: "2025-04-01",
  });
  await scope.store.properties.addInstalments([{
    propertyId: id, kind: "instalment", dueOn: "2026-01-01", baseAmount: 1_000,
  }]);

  await deleteProperty(scope, id);

  assert.equal((await listProperties(scope)).find((p) => p.id === id), undefined);
  /* THE CASCADE IS ASSERTED ON THE PORT'S OWN READS, so what is checked is the
     schema's `ON DELETE CASCADE` on whichever database is configured — and
     `migrations:check` is what holds the two declarations of it together. */
  assert.equal(
    (await scope.store.properties.costs()).filter((c) => c.propertyId === id).length,
    0, "costs cascade — they cannot outlive the property they describe",
  );
  assert.equal(
    (await scope.store.properties.instalments()).filter((i) => i.propertyId === id).length,
    0,
  );
});

test("deleting a property releases a loan rather than deleting it", async () => {
  /* `loans.property_id` is nullable and set null on delete, because a loan is a
     real obligation whether or not the thing it bought is still recorded here.
     Cascading it would quietly remove debt from net worth. */
  const id = await createProperty(scope, { ...FOUR, name: "Mortgaged" });
  const loan = await scope.store.loans.create({
    propertyId: id, name: "Hypothek", principal: 300_000,
    annualRate: 3.5, method: "annuity", termMonths: 360, firstPaymentOn: "2025-05-01",
  });

  await deleteProperty(scope, id);

  const row = await scope.store.loans.find(loan.id);
  assert.ok(row, "the loan survives");
  assert.equal(row!.propertyId, null, "detached, not destroyed");
});

test("one reader cannot see or touch another's property", async () => {
  const other = "e07a1001-9999-4999-8999-999999999999";
  const theirs = scopeFor(other);
  await theirs.store.users.ensure({ email: "entry2@example.invalid" });
  const mine = await createProperty(scope, { ...FOUR, name: "Mine" });

  assert.equal((await listProperties(theirs)).find((p) => p.id === mine), undefined);
  await assert.rejects(
    () => updateProperty(theirs, mine, { name: "Stolen" }), /No such property/,
  );
  await assert.rejects(() => deleteProperty(theirs, mine), /No such property/);
  assert.equal((await only(mine)).name, "Mine", "untouched");
});
