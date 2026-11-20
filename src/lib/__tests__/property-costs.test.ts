import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  addCost, createProperty, deleteCost, listProperties, suggestedCosts, updateCost,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   What buying actually cost, and the three states a cost can be in.

   THE WHOLE FILE TURNS ON ONE SENTENCE FROM THE GLOSSARY: "Incurred cost — a
   cost that has been paid. THE ONLY KIND that counts toward what a property
   cost." So `atCost` counts paid acquisition costs and nothing else, and a
   freshly entered purchase therefore looks incomplete. That is not a bug to be
   smoothed over; it is the figure being honest about what it can check against a
   transaction.

   The model got this wrong until this ticket — every cost counted, paid or not —
   and the test that was supposed to pin it seeded rows with no `paid_on` at all,
   so it asserted the wrong rule confidently. Both are fixed here.

   THREE PURPOSES, AND NO JURISDICTION MAY VARY THEM. Acquisition capitalises
   into the asset, financing bought only the borrowing, running is the cost of
   owning rather than buying. A pack renames the lines; it cannot change what
   they are.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE GOES THROUGH THE PORT SINCE khipu-private#144, WHICH IS WHY THIS FILE RUNS
   ON BOTH ADAPTERS. It used to open with `db.insert(s.users)` — the SQLite query
   builder — and three more direct writes below; those four lines were the whole
   reason a file about what a property cost could not be run against the database
   production uses. Nothing about the assertions changed. */
const USER = "c05a1000-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "costs@example.invalid" });

const only = async (id: number) => (await listProperties(scope)).find((p) => p.id === id)!;

function property(name: string, countryCode = "DE", price = 400_000) {
  return createProperty(scope, { name, countryCode, purchasePrice: price, contractDate: "2025-03-14" });
}

test("a paid acquisition cost is part of what the property cost", async () => {
  const id = await property("Paid up");
  await addCost(scope, { propertyId: id, kind: "transfer-tax", amount: 24_000, paidOn: "2025-04-02" });

  const p = await only(id);
  assert.equal(p.acquisitionCosts, 24_000);
  assert.equal(p.atCost, 424_000);
  assert.equal(p.costs.length, 1);
  assert.equal(p.costs[0]!.state, "incurred");
});

test("a COMMITTED cost is not part of it, however certain it is", async () => {
  /* Invoiced and unpaid. Certain, but not yet money that has moved — so it
     belongs in the forecast rather than the balance sheet, and putting it into
     `atCost` would claim the property cost something no transaction can show. */
  const id = await property("Invoiced");
  await addCost(scope, { propertyId: id, kind: "agent", amount: 14_280, dueOn: "2025-09-30" });

  const p = await only(id);
  assert.equal(p.atCost, 400_000, "the price alone");
  assert.equal(p.acquisitionCosts, 0, "nothing has been incurred");
  assert.equal(p.committedCosts, 14_280, "but it is carried, and named");
  assert.equal(p.costs[0]!.state, "committed");
});

test("paying a committed cost moves it into what the property cost", async () => {
  const id = await property("Then paid");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 6_000, dueOn: "2025-05-01" });
  assert.equal((await only(id)).atCost, 400_000);

  await updateCost(scope, cost, { paidOn: "2025-05-04" });

  const p = await only(id);
  assert.equal(p.atCost, 406_000);
  assert.equal(p.committedCosts, 0);
  assert.equal(p.costs[0]!.state, "incurred");
});

test("a FINANCING cost is never capitalised, paid or not", async () => {
  /* Registering the lender's charge bought no asset in any legal system, and it
     arrives on the same invoice as the purchase fees — which is exactly why
     `purpose` is declared by the kind rather than inferred from the payee. */
  const id = await property("Borrowed against");
  await addCost(scope, { propertyId: id, kind: "loan-security", amount: 2_400, paidOn: "2025-04-02" });

  const p = await only(id);
  assert.equal(p.financingCosts, 2_400);
  assert.equal(p.acquisitionCosts, 0);
  assert.equal(p.atCost, 400_000, "financing costs must not be capitalised into the asset");
});

test("a RUNNING cost is not part of it either", async () => {
  const id = await property("Renovated");
  await addCost(scope, { propertyId: id, kind: "repair", amount: 9_000, paidOn: "2026-02-01" });

  const p = await only(id);
  assert.equal(p.atCost, 400_000, "owning is not buying");
  assert.equal(p.acquisitionCosts, 0);
  assert.equal(p.runningCosts, 9_000);
});

test("an unpaid cost needs a due date, or it sits outside time", async () => {
  /* With neither date it can be in no total and no forecast: `atCost` counts
     only what is paid, and an expectation must have a date to fall on. A row
     that contributes to nothing is a row the reader will not know is ignored. */
  const id = await property("Undated");
  await assert.rejects(
    () => addCost(scope, { propertyId: id, kind: "notary", amount: 1_000 }),
    (e: Error) => /due date|paid/i.test(e.message),
  );
  assert.equal((await only(id)).costs.length, 0, "and nothing was written");
});

test("the kind must be one the app knows, because a typed kind drifts", async () => {
  /* "stamp-duty", "stamp duty", "SDLT", "transfer tax" — four spellings of one
     thing and nothing can group or total across properties again. */
  const id = await property("Typed by hand");
  await assert.rejects(() => addCost(scope, {
    propertyId: id, kind: "stamp duty", amount: 1_000, paidOn: "2025-04-02",
  }), /kind/i);
});

test("an amount that is not a positive number is refused", async () => {
  const id = await property("Bad amount");
  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(() => addCost(scope, {
      propertyId: id, kind: "notary", amount: bad, paidOn: "2025-04-02",
    }), /amount/i);
  }
});

test("a date that is not a date is refused, naming which one", async () => {
  const id = await property("Bad dates");
  await assert.rejects(() => addCost(scope, {
    propertyId: id, kind: "notary", amount: 100, paidOn: "2025-02-31",
  }), /paid/i);
  await assert.rejects(() => addCost(scope, {
    propertyId: id, kind: "notary", amount: 100, dueOn: "soon",
  }), /due/i);
});

test("costs can be edited and deleted, and the totals follow", async () => {
  const id = await property("Editable");
  const a = await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, paidOn: "2025-04-02" });
  const b = await addCost(scope, { propertyId: id, kind: "registry", amount: 2_000, paidOn: "2025-04-02" });
  assert.equal((await only(id)).atCost, 407_000);

  await updateCost(scope, a, { amount: 5_500, note: "final invoice" });
  assert.equal((await only(id)).atCost, 407_500);

  await deleteCost(scope, b);
  const p = await only(id);
  assert.equal(p.atCost, 405_500);
  assert.equal(p.costs.length, 1);
  assert.equal(p.costs[0]!.id, a);
  assert.equal(p.costs[0]!.note, "final invoice");
});

test("editing validates what adding validates", async () => {
  const id = await property("Guarded");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, paidOn: "2025-04-02" });
  await assert.rejects(() => updateCost(scope, cost, { amount: -1 }), /amount/i);
  await assert.rejects(() => updateCost(scope, cost, { kind: "invented" }), /kind/i);
  assert.equal((await only(id)).atCost, 405_000, "and nothing changed");
});

test("clearing the paid date on a cost with no due date is refused", async () => {
  /* The same rule as creating one, reached the other way round. Without it, an
     edit walks a row into the state the create path refuses. */
  const id = await property("Unpaying");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, paidOn: "2025-04-02" });
  await assert.rejects(
    () => updateCost(scope, cost, { paidOn: null }),
    (e: Error) => /due date|paid/i.test(e.message),
  );
});

test("the kind carries a local name where a pack has one, and a neutral one where not", async () => {
  const de = await property("In Germany", "DE");
  await addCost(scope, { propertyId: de, kind: "transfer-tax", amount: 24_000, paidOn: "2025-04-02" });
  assert.equal((await only(de)).costs[0]!.label, "Grunderwerbsteuer");

  const gb = await property("In Britain", "GB");
  await addCost(scope, { propertyId: gb, kind: "transfer-tax", amount: 12_000, paidOn: "2025-04-02" });
  assert.equal((await only(gb)).costs[0]!.label, "Transfer tax", "no pack, so the neutral name");
});

test("a suggested cost is a prefill and is never a row", async () => {
  /* THE TRAP THE THREE-WAY COST DISTINCTION EXISTS TO PREVENT. A pack's
     expectation priced against a purchase is one keystroke from looking like a
     figure the reader confirmed. Asking for suggestions must write nothing. */
  const id = await property("Suggested only", "DE");
  const before = (await only(id)).costs.length;

  const suggestions = suggestedCosts("DE", "BE", 400_000);
  assert.ok(suggestions.length > 0, "Germany has a pack, so there is something to suggest");

  assert.equal((await only(id)).costs.length, before, "reading suggestions wrote nothing");
  assert.equal((await only(id)).atCost, 400_000, "and moved no total");
  /* READ THROUGH THE REPOSITORY RATHER THAN WITH A `WHERE property_id = ?` OF
     ITS OWN, which is what this was. The repository read is user-scoped, so the
     filter here is on the property alone — and the rows asserted about are the
     same rows every other assertion in this file is about. */
  assert.equal(
    (await scope.store.properties.costs()).filter((c) => c.propertyId === id).length,
    0,
  );
});

test("a suggested cost with a degressive scale offers a range, never one rate", () => {
  /* The statutory notary scale falls as the price rises, so the familiar "1.5%"
     overstates it above about half a million. A single number here would be
     confidently wrong by four figures on a normal purchase. */
  const notary = suggestedCosts("DE", "BE", 400_000).find((c) => c.kind === "notary")!;
  assert.ok(notary.typicalPctRange, "a range");
  assert.equal(notary.ratePct, undefined, "and not a rate");
});

test("a linked transaction must be the reader's own", async () => {
  /* `transactionId` and `splitId` arrive from the client through a server
     action. Unvalidated they were a cross-tenant handle: attach somebody else's
     payment to your cost and — once ticket 07 lands — it leaves THEIR spending
     run rate through the allocations view. Everything else in this module gates
     on ownership; these two were passed straight through. */
  /* THE OTHER READER'S ROWS ARE BUILT THROUGH THEIR OWN SCOPE, and that is a
     stronger fixture than the three direct inserts it replaces rather than a
     transliteration of them. Those named `userId: other` inside an insert that
     would have accepted whatever was written there; a scope cannot name a user
     id at all — `src/domain/store.ts` argues that is the whole point of
     building a repository FOR one — so the rows are theirs by construction. */
  const other = "c05a1002-cccc-4ccc-8ccc-cccccccccccc";
  const theirs = scopeFor(other);
  await theirs.store.users.ensure({ email: "costs3@example.invalid" });
  const acct = await theirs.store.accounts.create({
    sourceKey: "cst-x", name: "Theirs", institution: "ing", kind: "checking",
  });
  const theirTx = await theirs.store.transactions.create({
    accountId: acct.id, date: "2025-01-01", amount: -99, currency: "EUR",
    description: "not mine", externalId: "cst-x-1",
  });

  const id = await property("Linking");
  await assert.rejects(() => addCost(scope, {
    propertyId: id, kind: "notary", amount: 10, paidOn: "2025-01-02", transactionId: theirTx.id,
  }), /No such transaction/);

  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 10, paidOn: "2025-01-02" });
  await assert.rejects(
    () => updateCost(scope, cost, { transactionId: theirTx.id }), /No such transaction/,
  );
  assert.equal((await only(id)).costs[0]!.transactionId, null, "and nothing was linked");
});

test("a cost with neither date counts toward nothing, so it is named", async () => {
  /* It cannot be created any more, but the column permits it and no backfill
     ran, so a legacy row can exist. Excluded from `atCost` AND from
     `committedCosts` it would be a figure missing from every total on the
     screen — a gap in the data indistinguishable from a gap in the finances. */
  const id = await property("Legacy");
  /* PLANTED THROUGH THE REPOSITORY AND NOT THROUGH `addCost`, WHICH IS THE
     POINT. `addCost` refuses a row with neither date and the COLUMN still
     permits one, so the legacy state has to be written where the rule is not —
     and the port is that place on both adapters, where this was a SQLite
     insert. */
  await scope.store.properties.addCost({
    propertyId: id, kind: "notary", amount: 3_000,
  });

  const p = await only(id);
  assert.equal(p.atCost, 400_000, "not paid, so not part of what it cost");
  assert.equal(p.costs[0]!.state, "undated", "and it says so");
  assert.equal(p.committedCosts, 3_000, "counted somewhere rather than nowhere");
});

test("one reader cannot touch another's cost", async () => {
  const other = "c05a1001-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const theirs = scopeFor(other);
  await theirs.store.users.ensure({ email: "costs2@example.invalid" });
  const id = await property("Mine");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, paidOn: "2025-04-02" });

  await assert.rejects(() => addCost(theirs, {
    propertyId: id, kind: "notary", amount: 1, paidOn: "2025-04-02",
  }), /No such property/);
  await assert.rejects(() => updateCost(theirs, cost, { amount: 1 }), /No such cost/);
  await assert.rejects(() => deleteCost(theirs, cost), /No such cost/);
  assert.equal((await only(id)).atCost, 405_000, "untouched");
});
