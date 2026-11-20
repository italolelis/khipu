import assert from "node:assert/strict";
import { test } from "node:test";
import { matchInstalmentPayment, type PaymentCharge } from "@/lib/property/payments";

/* ---------------------------------------------------------------------------
   Which bank payment settled this instalment?

   THE POINT OF LINKING IS THAT IT TAKES THE PAYMENT OUT OF ORDINARY SPENDING.
   `transaction_allocations` reads the link to claim the charge, so an instalment
   recorded as paid with nothing linked leaves the money counted twice: once as
   the plan and once as the month's spending. Found in testing, and nothing on any
   screen said so.

   THE APP OFFERS, THE READER CONFIRMS. A hand-entered row is theirs to correct,
   and a wrong link moves real money out of a real run rate — so this proposes a
   candidate and never writes one, the same shape as every other proposal here.

   AND IT REFUSES WHEN IT CANNOT TELL. Two charges equally close to one
   instalment is a conflict, and this app surfaces a conflict rather than picking
   from it. Silence is also the honest answer when nothing matches at all: that
   is a gap in the IMPORT, which is worth knowing and is not this function's to
   paper over.
--------------------------------------------------------------------------- */

/* SYNTHETIC FIGURES THROUGHOUT. AGENTS.md § Data safety: no real amounts in
   source, and "found in testing" is enough to make the point. The first version
   of this file carried the owner's actual instalment, the bank's actual
   transaction id and the exact cent difference between them — none of which the
   arithmetic needs. A round 1,000 against 1,000.37 proves the same tolerance. */
const paid = (o: Partial<Parameters<typeof matchInstalmentPayment>[0]> = {}) => ({
  paidOn: "2026-05-12", paidAmount: 1_000, currency: "BRL", ...o,
});
const charge = (id: number, date: string, amount: number, currency = "BRL"): PaymentCharge =>
  ({ id, date, amount, currency });

test("THE SHAPE FOUND IN TESTING: a boleto a few cents off the recorded figure is proposed", () => {
  /* The case this exists for, found in testing: a round figure entered by
     hand against a bank amount a fraction of a per cent away, on the same day,
     the only unclaimed charge to that payee — and nothing offered the link. */
  const m = matchInstalmentPayment(paid(), [charge(7, "2026-05-12", -1_000.37)]);
  assert.equal(m?.id, 7);
  assert.equal(m?.ambiguous, false);
});

test("NOTHING CLOSE IS NULL, because that is a gap in the import and worth saying", () => {
  /* The second real case: an instalment recorded as paid from the owner's own
     sheet, with no matching transaction anywhere in the imported statements —
     either the import has a hole or it was paid from an account nobody
     connected. Both are worth knowing, and neither is fixed by attaching the
     nearest unrelated charge. */
  assert.equal(matchInstalmentPayment(paid(), []), null);
  assert.equal(matchInstalmentPayment(paid(), [charge(1, "2026-05-12", -400)]), null);
  assert.equal(matchInstalmentPayment(paid(), [charge(1, "2026-01-01", -1_000.37)]), null);
});

test("A CURRENCY MISMATCH IS NEVER A MATCH, whatever the number says", () => {
  /* One figure in two currencies is two amounts several times apart. Matching on
     the number alone would attach a European charge to a Brazilian plan and move
     the money out of the wrong run rate. */
  assert.equal(matchInstalmentPayment(paid(), [charge(1, "2026-05-12", -1_000.37, "EUR")]), null);
});

test("A CREDIT IS NOT A PAYMENT", () => {
  // Money arriving cannot have settled an instalment, however well it matches.
  assert.equal(matchInstalmentPayment(paid(), [charge(1, "2026-05-12", 1_000.37)]), null);
});

test("TWO EQUALLY GOOD CANDIDATES ARE REPORTED AS AMBIGUOUS, not chosen between", () => {
  /* A developer taking two identical boletos on one day is exactly the shape
     that makes a guess dangerous, and the app's rule is to surface a conflict
     rather than resolve it. Both are returned so the reader can pick. */
  const m = matchInstalmentPayment(paid(), [
    charge(1, "2026-05-12", -1_000),
    charge(2, "2026-05-12", -1_000),
  ]);
  assert.equal(m?.ambiguous, true);
  assert.deepEqual(m?.alternatives.map((c) => c.id).sort(), [1, 2]);
});

test("the closest amount wins when one is plainly better", () => {
  const m = matchInstalmentPayment(paid(), [
    charge(1, "2026-05-12", -1_008),
    charge(2, "2026-05-12", -1_000.37),
  ]);
  assert.equal(m?.id, 2);
  assert.equal(m?.ambiguous, false);
});

test("a payment settling a day or two late still matches, and reports the gap", () => {
  /* A boleto is not always debited the day it is recorded as paid, so a small
     lag is ordinary. It is REPORTED rather than hidden, because a link the
     reader is being asked to confirm should show what is imperfect about it. */
  const m = matchInstalmentPayment(paid(), [charge(1, "2026-05-14", -1_000)]);
  assert.equal(m?.id, 1);
  assert.equal(m?.daysApart, 2);
});

test("A LARGE DATE GAP IS NOT A LATE PAYMENT, it is a different charge", () => {
  assert.equal(matchInstalmentPayment(paid(), [charge(1, "2026-06-30", -1_000)]), null);
});

test("an instalment with no paid amount proposes nothing, even against a tiny charge", () => {
  /* Reachable from an older row, and the case that makes the guard load-bearing
     rather than decorative: the tolerance has an ABSOLUTE FLOOR of one unit so a
     small instalment is not held to a few cents, and against a recorded amount of
     zero that floor admits any charge under a unit. So a fifty-centavo bank fee
     would be offered as the payment that settled the instalment.

     The first version of this test used a large charge, which the relative
     tolerance rejected on its own — so deleting the guard changed nothing and the
     test passed either way. */
  assert.equal(
    matchInstalmentPayment(paid({ paidAmount: 0 }), [charge(1, "2026-05-12", -0.5)]),
    null,
    "a zero recorded amount matched a charge through the absolute floor",
  );
  assert.equal(matchInstalmentPayment(paid({ paidAmount: 0 }), [charge(1, "2026-05-12", -1_000)]), null);
  // And no date is no match either, rather than matching on the amount alone.
  assert.equal(matchInstalmentPayment(paid({ paidOn: "" }), [charge(1, "2026-05-12", -1_000)]), null);
});

test("a proposal never claims a precision it does not have", () => {
  // The delta is what the reader checks the offer against, so it is reported
  // rather than rounded away.
  const m = matchInstalmentPayment(paid(), [charge(7, "2026-05-12", -1_000.37)])!;
  assert.ok(Math.abs(m.amountApart - 0.37) < 1e-9, `reported ${m.amountApart}`);
});
