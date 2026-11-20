/* ---------------------------------------------------------------------------
   Which bank payment settled an instalment.

   WHY A MISSING LINK COSTS SOMETHING. `transaction_allocations` reads
   `property_instalments.transaction_id` to claim the charge, which is what takes
   the payment out of ordinary spending. An instalment recorded as paid with
   nothing linked therefore counts the same money twice — once as the plan and
   once as the month's run rate — and no screen said so. Two rows on the real
   database were in exactly that state: one with a candidate 37 centavos away,
   and one with no candidate at all.

   THOSE TWO CASES NEED DIFFERENT ANSWERS AND THAT IS THE WHOLE DESIGN. A near
   miss is an offer for the reader to confirm. Nothing at all is a gap in the
   IMPORT — a statement that was never pulled, or an account nobody connected —
   which is worth knowing and is not fixed by attaching the nearest unrelated
   charge. So this returns a candidate or null, and the caller says which.

   IT PROPOSES AND NEVER WRITES. The rows here were entered by hand and are the
   reader's to correct; a wrong link moves real money out of a real run rate.
   Same shape as every other proposal in this module, and the same rule as the
   crypto reconciliation: where two charges fit equally well, report the conflict
   rather than pick from it.

   NO DATABASE AND NO CLOCK. Charges in, one answer out, so every way this can be
   wrong is arithmetic over a list.
--------------------------------------------------------------------------- */

/** A candidate outflow, as the read model has it. `amount` is negative. */
export type PaymentCharge = {
  id: number;
  date: string;
  amount: number;
  currency: string;
};

export type PaymentMatch = PaymentCharge & {
  /** How far the charge is from the recorded figure, absolute. */
  amountApart: number;
  /** How many days apart, absolute. */
  daysApart: number;
  /**
   * Whether more than one charge fits equally well.
   *
   * The caller must not auto-accept an ambiguous match. Two identical boletos on
   * one day is a real shape for a developer plan, and guessing between them
   * moves money out of the wrong month with nothing on screen saying a guess was
   * made.
   */
  ambiguous: boolean;
  /** Every charge that fit, when ambiguous. One entry otherwise. */
  alternatives: PaymentCharge[];
};

/**
 * How far a charge may differ from the recorded amount, as a fraction.
 *
 * One per cent. The recorded figure is what the reader typed and the charge is
 * what the bank did, so they should be nearly identical — the case found in
 * testing was a few thousandths of one per cent apart, a rounded hand entry.
 * Wide enough to absorb
 * that and a centavo of index arithmetic; far too narrow to reach the next
 * instalment in a series, which steps by less than one per cent a month but is
 * a month away and so excluded by the date rule first.
 */
const AMOUNT_TOLERANCE = 0.01;

/** And an absolute floor, so a small instalment is not held to a few cents. */
const AMOUNT_FLOOR = 1;

/** A boleto is not always debited the day it is recorded as paid. */
const DAYS_TOLERANCE = 3;

const DAY = 86_400_000;

/**
 * The charge that most likely settled this instalment, or null.
 *
 * Null is a real answer and the caller must render it as one: it means the
 * imported statements contain nothing that could have paid this.
 */
export function matchInstalmentPayment(
  instalment: { paidOn: string; paidAmount: number; currency: string },
  charges: PaymentCharge[],
): PaymentMatch | null {
  const at = Date.parse(`${instalment.paidOn}T00:00:00Z`);
  // A row with no paid amount or no paid date must not fall back to matching on
  // whichever half it has — the date alone would attach whatever the account
  // happened to pay that day.
  if (!Number.isFinite(at) || !(instalment.paidAmount > 0)) return null;

  const allowed = Math.max(instalment.paidAmount * AMOUNT_TOLERANCE, AMOUNT_FLOOR);

  const fits = charges
    .filter((c) => {
      // An inflow cannot have settled anything, however well it matches.
      if (!(c.amount < 0)) return false;
      /* CURRENCY IS EXACT AND IS NOT A PREFERENCE. One figure in two currencies
         is two amounts several times apart, and matching on the number alone
         would move a European charge out of a Brazilian plan's run rate. */
      if (c.currency !== instalment.currency) return false;
      const days = Math.abs(Date.parse(`${c.date}T00:00:00Z`) - at) / DAY;
      if (!(days <= DAYS_TOLERANCE)) return false;
      return Math.abs(Math.abs(c.amount) - instalment.paidAmount) <= allowed;
    })
    .map((c) => ({
      c,
      amountApart: Math.abs(Math.abs(c.amount) - instalment.paidAmount),
      daysApart: Math.round(Math.abs(Date.parse(`${c.date}T00:00:00Z`) - at) / DAY),
    }))
    // Closest on amount first, then on date. Amount leads because it is the more
    // specific of the two: a plan's own instalments are a month apart.
    .sort((a, b) => a.amountApart - b.amountApart || a.daysApart - b.daysApart);

  const best = fits[0];
  if (!best) return null;

  /* AMBIGUOUS MEANS INDISTINGUISHABLE, not merely "more than one fit". A charge
     37 centavos away and another eighty reais away are both inside the
     tolerance and the first is plainly the answer; two charges for the same
     amount on the same day are not. */
  const tied = fits.filter(
    (f) => f.amountApart === best.amountApart && f.daysApart === best.daysApart,
  );

  return {
    ...best.c,
    amountApart: best.amountApart,
    daysApart: best.daysApart,
    ambiguous: tied.length > 1,
    alternatives: tied.map((f) => f.c),
  };
}
