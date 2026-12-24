import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  addInstalment, addInstalmentSeries, createProperty, deleteInstalment,
  linkInstalmentToPayment, listProperties, markInstalmentPaid,
  unlinkedInstalmentPayments, updateInstalment,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   Paying a seller directly, before the thing exists.

   AN INSTALMENT PLAN IS NOT A LOAN and the difference is not pedantic: there is
   no interest, no security and usually no title yet. Modelling it as debt would
   put it on the wrong side of net worth and invent an interest cost that nobody
   is charging.

   THE STORED FIGURE IS THE CONTRACT ONE, ALWAYS. In Brazil the instalments and
   the handover balloon are index-linked to a construction-cost series, so the
   number in the contract is not the number that will leave the account — and
   storing today's estimate guarantees it is stale next month and makes the
   balloon unforecastable, which is the one figure the reader most needs. So
   `baseAmount` is the contract, `indexCode` says it will move, and every screen
   that shows it says which it is.

   AND WHAT WAS ACTUALLY PAID IS RECORDED BESIDE IT, so the two can disagree
   visibly. On an indexed series they always will.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE GOES THROUGH THE PORT SINCE khipu-private#144, so this file runs on either
   adapter. ONE TEST LEFT IT: the FX-tracking case moved to
   `./property-instalment-fx.test.ts`, because `trackedCurrencies` still drives
   `scope.db` and belongs to the price-sync batch. Its header says so. */
const USER = "1057a100-ffff-4fff-8fff-ffffffffffff";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "instalments@example.invalid" });

const only = async (id: number) =>
  (await listProperties(scope)).find((p) => p.id === id)!;

function property(name: string, currency = "BRL") {
  return createProperty(scope, {
    name, countryCode: "BR", purchasePrice: 900_000, contractDate: "2024-11-02", currency,
  });
}

test("a plan is a deposit, a run of instalments, a top-up and a balloon", async () => {
  const id = await property("Apartamento");
  await addInstalment(scope, { propertyId: id, kind: "deposit", dueOn: "2024-11-10", baseAmount: 90_000 });
  await addInstalmentSeries(scope, {
    propertyId: id, kind: "instalment", count: 24, everyMonths: 1,
    firstDueOn: "2024-12-10", baseAmount: 8_000, indexCode: "INCC",
  });
  await addInstalment(scope, { propertyId: id, kind: "top-up", dueOn: "2025-06-10", baseAmount: 30_000 });
  await addInstalment(scope, {
    propertyId: id, kind: "handover", dueOn: "2099-06-30", baseAmount: 400_000, indexCode: "INCC",
  });

  const p = await only(id);
  assert.equal(p.instalments.length, 27, "one deposit, 24 instalments, a top-up and a balloon");
  assert.deepEqual(
    [...new Set(p.instalments.map((i) => i.kind))].sort(),
    ["deposit", "handover", "instalment", "top-up"],
  );
  // The series is monthly and starts where it was told to.
  const series = p.instalments.filter((i) => i.kind === "instalment").map((i) => i.dueOn).sort();
  assert.equal(series[0], "2024-12-10");
  assert.equal(series[23], "2026-11-10");
});

test("what is outstanding counts only unpaid instalments still ahead", async () => {
  const id = await property("Outstanding");
  await addInstalment(scope, { propertyId: id, kind: "deposit", dueOn: "2024-11-10", baseAmount: 50_000 });
  await addInstalment(scope, { propertyId: id, kind: "handover", dueOn: "2099-06-30", baseAmount: 300_000 });
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2098-01-10", baseAmount: 10_000 });

  const p = await only(id);
  /* The deposit is in the past and unpaid, which is a different problem from
     money still to come — it does not belong in "outstanding ahead". */
  assert.equal(p.instalmentsOutstanding, 310_000);
  assert.equal(p.largestInstalmentAhead?.amount, 300_000);
  assert.equal(p.largestInstalmentAhead?.dueOn, "2099-06-30", "the balloon, which is the point");
});

test("an unpaid instalment ahead means it is still being built, whatever the dates say", async () => {
  /* Status is derived, and an outstanding instalment outranks a handover date
     that has passed: if the seller is still being paid, it is not finished. */
  const id = await property("Building");
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 5_000 });
  assert.equal((await only(id)).status, "building");

  await markInstalmentPaid(scope, (await only(id)).instalments[0]!.id, {
    paidOn: "2098-01-10", paidAmount: 5_000,
  });
  assert.equal((await only(id)).status, "held", "and paid off, it is not");
});

test("the contract figure and what was actually paid are both kept", async () => {
  /* On an indexed series they differ by construction, and the difference is the
     information: it is what the index actually did. */
  const id = await property("Indexed");
  const one = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-01-10", baseAmount: 8_000, indexCode: "INCC",
  });

  await markInstalmentPaid(scope, one, { paidOn: "2025-01-12", paidAmount: 8_642.19 });

  const i = (await only(id)).instalments.find((x) => x.id === one)!;
  assert.equal(i.baseAmount, 8_000, "the contract figure is untouched");
  assert.equal(i.paidAmount, 8_642.19, "and what left the account is beside it");
  assert.equal(i.paidOn, "2025-01-12");
  assert.equal(i.state, "paid");
});

test("an indexed instalment says its figure is the contract one", async () => {
  const id = await property("Labelled");
  const indexed = await addInstalment(scope, {
    propertyId: id, kind: "handover", dueOn: "2099-06-30", baseAmount: 400_000, indexCode: "INCC",
  });
  const fixed = await addInstalment(scope, {
    propertyId: id, kind: "top-up", dueOn: "2099-07-30", baseAmount: 10_000,
  });

  const rows = (await only(id)).instalments;
  assert.equal(rows.find((i) => i.id === indexed)!.indexed, true);
  assert.equal(rows.find((i) => i.id === indexed)!.indexCode, "INCC");
  assert.equal(rows.find((i) => i.id === fixed)!.indexed, false,
    "a fixed instalment is not labelled as moving, because it is not");
});

test("an instalment plan is not a loan, and adds no debt", async () => {
  const id = await property("Not a loan");
  await addInstalment(scope, { propertyId: id, kind: "handover", dueOn: "2099-06-30", baseAmount: 400_000 });

  const p = await only(id);
  assert.equal(p.debt, 0, "no lender, no interest, no security — not debt");
  assert.deepEqual(p.loans, []);
  assert.equal(p.instalmentsOutstanding, 400_000, "owed to a seller, and reported as that");
});

test("what cannot be an instalment is refused, in words", async () => {
  const id = await property("Refusals");
  await assert.rejects(() => addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-02-31", baseAmount: 100,
  }), /due date/i);
  await assert.rejects(() => addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-01-10", baseAmount: 0,
  }), /amount/i);
  await assert.rejects(() => addInstalment(scope, {
    propertyId: id, kind: "whatever" as never, dueOn: "2025-01-10", baseAmount: 100,
  }), /kind/i);
  await assert.rejects(() => addInstalmentSeries(scope, {
    propertyId: id, kind: "instalment", count: 0, everyMonths: 1,
    firstDueOn: "2025-01-10", baseAmount: 100,
  }), /how many/i);
  await assert.rejects(() => addInstalmentSeries(scope, {
    propertyId: id, kind: "instalment", count: 500, everyMonths: 1,
    firstDueOn: "2025-01-10", baseAmount: 100,
  }), /how many/i);
});

test("marking one paid needs a real date and a positive amount", async () => {
  const id = await property("Paying");
  const one = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 8_000,
  });
  await assert.rejects(
    () => markInstalmentPaid(scope, one, { paidOn: "soon", paidAmount: 1 }), /paid date/i,
  );
  await assert.rejects(
    () => markInstalmentPaid(scope, one, { paidOn: "2098-01-12", paidAmount: -1 }), /amount/i,
  );
  /* DUE, not overdue — the first version of this dated the instalment in the past
     and then asserted "due", which is a different state. A date already gone is a
     different problem from one still to come and the view says so. */
  assert.equal((await only(id)).instalments[0]!.state, "due", "and nothing changed");
});

test("editing and deleting work, and the totals follow", async () => {
  const id = await property("Editable");
  const a = await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 5_000 });
  const b = await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2099-02-10", baseAmount: 5_000 });
  assert.equal((await only(id)).instalmentsOutstanding, 10_000);

  await updateInstalment(scope, a, { baseAmount: 7_500 });
  assert.equal((await only(id)).instalmentsOutstanding, 12_500);

  await deleteInstalment(scope, b);
  assert.equal((await only(id)).instalmentsOutstanding, 7_500);
  assert.equal((await only(id)).instalments.length, 1);
});

test("one reader cannot touch another's instalment", async () => {
  const other = "1057a101-0000-4000-8000-000000000000";
  const theirs = scopeFor(other);
  await theirs.store.users.ensure({ email: "instalments2@example.invalid" });
  const id = await property("Mine");
  const one = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 5_000,
  });

  await assert.rejects(() => addInstalment(theirs, {
    propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 1,
  }), /No such property/);
  await assert.rejects(
    () => updateInstalment(theirs, one, { baseAmount: 1 }), /No such instalment/,
  );
  await assert.rejects(
    () => markInstalmentPaid(theirs, one, { paidOn: "2025-01-01", paidAmount: 1 }),
    /No such instalment/,
  );
  await assert.rejects(() => deleteInstalment(theirs, one), /No such instalment/);
  assert.equal((await only(id)).instalmentsOutstanding, 5_000, "untouched");
});

test("an instalment due TODAY is still to come, on both sides of the screen", async () => {
  /* THE BUG THE PREVIOUS COMMIT'S COMMENT CLAIMED TO HAVE FIXED, re-created one
     comparison over. The row's own state said "due" for today while the total
     used `dueOn > now` and dropped it, so the section and the stat tile disagreed
     by exactly that amount on the single day it mattered. Being due today is not
     being late. */
  const id = await property("Due today");
  const today = new Date().toISOString().slice(0, 10);
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: today, baseAmount: 5_000 });

  const p = await only(id);
  assert.equal(p.instalments[0]!.state, "due", "not overdue");
  assert.equal(p.instalmentsOutstanding, 5_000, "and counted in what is still to come");
});

test("an overdue unpaid instalment still means it is being built", async () => {
  /* "Whatever the dates say" cuts both ways. An off-plan flat whose instalments
     are all late was flipping to `held`, which reads as finished — when in fact
     the seller is still owed and the reader is behind. */
  const id = await createProperty(scope, {
    name: "Late", countryCode: "BR", purchasePrice: 900_000,
    contractDate: "2024-11-02", currency: "BRL", handoverDate: "2024-01-01",
  });
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2025-01-10", baseAmount: 5_000 });

  const p = await only(id);
  assert.equal(p.instalments[0]!.state, "overdue");
  assert.equal(p.status, "building", "being late does not complete a purchase");
});

test("an instalment in another currency is named, not summed at par", async () => {
  /* The same 1:1 assumption for the third time in this feature — and here the
     total was rendered with the property's own currency symbol on it, which is
     the version that looks completely fine. */
  const id = await property("Mixed", "BRL");
  await addInstalment(scope, { propertyId: id, kind: "handover", dueOn: "2099-01-01", baseAmount: 100_000 });
  await addInstalment(scope, {
    /* A real code, since an instalment's currency is checked against ISO at
       write (X-6bbd3356c1); anything but the property's own is the case. */
    propertyId: id, kind: "top-up", dueOn: "2099-02-01", baseAmount: 50_000, currency: "MNT",
  });

  const p = await only(id);
  assert.equal(p.instalmentsOutstanding, 100_000, "only the property's own currency");
  assert.equal(p.instalmentsExcluded.length, 1);
  assert.equal(p.instalmentsExcluded[0]!.currency, "MNT");
});

test("correcting what was paid keeps the link to the transaction that settled it", async () => {
  /* `transactionId ?? null` overwrote the link on every write, so fixing a typo in
     the amount silently dropped it — and that link is what the allocations view
     reads to claim the payment, so the charge would quietly return to the
     spending run rate. */
  const id = await property("Linked");
  const acct = await scope.store.accounts.create({
    sourceKey: "ins-lnk", name: "Conta", institution: "ing", kind: "checking",
  });
  const tx = await scope.store.transactions.create({
    accountId: acct.id, date: "2025-01-11", amount: -5_000, currency: "BRL",
    description: "parcela", externalId: "ins-lnk-1",
  });

  const one = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-01-10", baseAmount: 5_000,
  });
  await markInstalmentPaid(scope, one, {
    paidOn: "2025-01-11", paidAmount: 5_000, transactionId: tx.id,
  });
  assert.equal((await only(id)).instalments[0]!.transactionId, tx.id);

  await markInstalmentPaid(scope, one, { paidOn: "2025-01-11", paidAmount: 5_100 });
  assert.equal(
    (await only(id)).instalments[0]!.transactionId, tx.id, "the link survives a correction",
  );

  await markInstalmentPaid(scope, one, { paidOn: null, paidAmount: null });
  assert.equal((await only(id)).instalments[0]!.transactionId, null, "but un-paying clears it");
});

test("paid means paid for an amount", async () => {
  const id = await property("Half state");
  const one = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2099-01-10", baseAmount: 8_000,
  });
  await assert.rejects(
    () => markInstalmentPaid(scope, one, { paidOn: "2098-01-12", paidAmount: null }),
    /how much/i,
    "a row reading paid with an empty amount satisfies neither half of the rule",
  );
});

/* ---------------------------------------------------------------------------
   A PAID INSTALMENT WITH NOTHING LINKED, AND THE CHARGE THAT PROBABLY WAS IT.

   ADDED BY khipu-private#144, AND THE REASON IS THAT IT HAD NO TEST AT ALL.
   `transaction_allocations` reads `property_instalments.transaction_id` to claim
   a charge, which is what takes the payment out of ordinary spending — so an
   instalment marked paid with nothing linked leaves the money counted twice,
   once as the plan and once as the month's run rate. Two rows on the real
   database were in that state and no screen mentioned it. The matcher's
   arithmetic is covered in `../property/__tests__/instalment-payments.test.ts`,
   which takes charges in and needs no store; what was uncovered is the READ that
   finds the candidates, and it is the only caller of `reports.spareCharges(null)`.

   `null` IS THE HALF THAT CANNOT BE COVERED ANYWHERE ELSE. The series detector
   passes a cap; this passes none, and the two dialects spell "no limit"
   differently — `limit null` is every row on Postgres and a datatype error on
   SQLite, where the query coalesces to a negative bound instead. Nothing but
   this test runs that expression.
--------------------------------------------------------------------------- */

test("a paid instalment with no link is offered the charge that settled it", async () => {
  const id = await property("Unlinked", "BRL");
  const acct = await scope.store.accounts.create({
    sourceKey: "ins-unl", name: "Conta", institution: "ing", kind: "checking",
  });
  /* WITHIN THE TOLERANCES AND NOT EXACT, which is the shape found on the real
     database: a hand-entered figure a few thousandths of a per cent from what
     the bank did, a day late. An exact match would pass with the tolerances
     deleted. */
  const charge = await scope.store.transactions.create({
    accountId: acct.id, date: "2025-03-12", amount: -7_001.5, currency: "BRL",
    description: "parcela marco", externalId: "ins-unl-1",
  });

  const paid = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-03-10", baseAmount: 7_000, currency: "BRL",
  });
  await markInstalmentPaid(scope, paid, { paidOn: "2025-03-11", paidAmount: 7_000 });

  const rows = await unlinkedInstalmentPayments(scope, id);
  assert.equal(rows.length, 1, "one instalment is paid and unlinked");
  assert.equal(rows[0]!.id, paid);
  assert.equal(rows[0]!.paidAmount, 7_000, "the figure the reader typed");
  assert.equal(typeof rows[0]!.paidAmount, "number");
  assert.ok(rows[0]!.match, "and the charge that probably settled it was found");
  assert.equal(rows[0]!.match!.id, charge.id);
  assert.equal(rows[0]!.match!.amount, -7_001.5, "signed as stored, and a number from both");
  assert.equal(rows[0]!.match!.currency, "BRL");
  assert.equal(rows[0]!.match!.daysApart, 1);
  assert.equal(rows[0]!.match!.ambiguous, false);

  /* AND LINKING IT TAKES IT OFF THE LIST, which is the whole point: the charge
     is claimed by the plan now, so it is neither unlinked nor spare. */
  await linkInstalmentToPayment(scope, paid, charge.id);
  assert.deepEqual(await unlinkedInstalmentPayments(scope, id), [],
    "the link was recorded, so there is nothing left to offer");
});

test("…and nothing at all is a gap in the DATA, reported as a null match", async () => {
  /* The two answers are different and both are useful. A near miss is an offer;
     nothing at all means a statement was never imported or an account is not
     connected, which is a gap in the data rather than in the plan — and the same
     gap would be hiding other spending. */
  const id = await property("Nothing to match", "BRL");
  const paid = await addInstalment(scope, {
    propertyId: id, kind: "handover", dueOn: "2030-01-10", baseAmount: 99_999, currency: "BRL",
  });
  await markInstalmentPaid(scope, paid, { paidOn: "2030-01-11", paidAmount: 99_999 });

  const rows = await unlinkedInstalmentPayments(scope, id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.match, null, "no candidate is null, never the nearest unrelated charge");
});

test("an instalment that is not paid is not on the unlinked list at all", async () => {
  /* The predicate is "paid, with no transaction", and it used to be a WHERE
     clause the compiler could not see. It is a filter with a type predicate now,
     so this pins the half of it that is not about types. */
  const id = await property("Not paid", "BRL");
  await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2030-02-10", baseAmount: 1_000, currency: "BRL",
  });
  assert.deepEqual(await unlinkedInstalmentPayments(scope, id), []);
});

test("`everyMonths` is the spacing, and a quarterly run is three months apart", async () => {
  /* WRITTEN BECAUSE A MUTATION SURVIVED. Every other series test uses
     `everyMonths: 1`, where `n * everyMonths` and `n` are the same number — so
     deleting the multiplication changed no assertion in this file, and a
     contract read as "eight payments, one each quarter" would have been written
     as eight consecutive months. The dates are the whole of what a plan is, and
     a wrong one moves both the forecast and the balloon.

     `addMonths` CLAMPS INTO A SHORTER MONTH rather than overflowing, which is
     why the 31st plus one month is the 28th and not the 3rd of the next — and
     why the first due date here is deliberately the 31st. */
  const id = await property("Quarterly");
  const ids = await addInstalmentSeries(scope, {
    propertyId: id, kind: "instalment", count: 5, everyMonths: 3,
    firstDueOn: "2026-01-31", baseAmount: 1_000,
  });
  assert.equal(ids.length, 5, "one row per instalment, in one statement");

  const due = (await only(id)).instalments.map((i) => i.dueOn);
  assert.deepEqual(
    due,
    ["2026-01-31", "2026-04-30", "2026-07-31", "2026-10-31", "2027-01-31"],
    "three months apart, and April clamped to the 30th",
  );
});
