import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   What the reader has already committed to, before they decide anything.

   THE PORT EXISTS SO THAT CASHFLOW AND BUDGET NEVER LEARN WHAT A SUBSCRIPTION
   IS. They ask one question — "what is already spoken for, by category, in this
   month" — and something answers it. Subscriptions answer it today. A loan
   schedule, a savings plan with a standing order, a tax instalment and a
   property mortgage all answer the same question, and each should arrive as one
   new file plus a registry line, exactly as a bank does through `SourceAdapter`.

   Written this way because the alternative was already visible: Budget importing
   `lib/subscriptions`, Cashflow importing it too, and a third caller later
   importing it slightly differently. Three copies of "annualise, then divide by
   twelve" drift within a fortnight — the same failure this codebase has already
   had with two reapply loops and two bucket-colour maps.

   TWO RULES THAT MAKE IT SAFE TO ADD TOGETHER.

   1. AN EXPECTATION IS ALWAYS IN THE FUTURE. A source must never emit a charge
      for a date that has already been booked, because the transaction for it
      already exists and the reader would be shown the same euro twice. Past is
      transactions; future is expectations; the boundary is today and nothing
      straddles it.

   2. AN EXPECTATION IS NOT A FACT AND MUST NEVER BE PRESENTED AS ONE. Every
      charge carries the source that produced it so the screen can say where a
      figure came from, and so a reader who disagrees knows which list to go and
      edit.
--------------------------------------------------------------------------- */

/**
 * WHICH KIND OF PROMISE A CHARGE IS, declared by the source that emitted it (#118).
 *
 * "Committed" meant three different sets on three pages because nothing said which set a
 * figure was over. The scope travels with the charge, so any total built from charges can be
 * split back into the same three rungs, and a page that labels its figure with a scope reads
 * the same list the ladder does. It is a port concern rather than a UI one for the same reason
 * `sourceId` is: only the source knows whether a rent payment is a subscription.
 *
 *   subscriptions    subscriptions, memberships and insurance: the ones a reader can cancel
 *   other-recurring  rent, utilities, childcare and the like: they recur, there is no decision
 *   property         instalments owed to a seller, loan repayments and costs invoiced and unpaid
 */
export type CommitmentScope = "subscriptions" | "other-recurring" | "property";

/** One charge somebody expects to make, at a date that has not happened yet. */
export type ExpectedCharge = {
  /** YYYY-MM-DD. Strictly after today — see rule 1. */
  date: string;
  /** Magnitude, positive. The sign is implied by this being an outflow. */
  amount: number;
  currency: string;
  /** Where it will land in the budget. Null when nobody has filed it. */
  categoryId: string | null;
  /** For the UI: "Netflix", "Car loan instalment". */
  label: string;
  /** Which source said so, so a figure can always be traced back. */
  sourceId: string;
  /** That source's own id for the thing, so a row can link to it. */
  ref: string;
  /** Which kind of promise it is; see `CommitmentScope`. */
  scope: CommitmentScope;
};

/**
 * Something that knows about money already promised.
 *
 * `expected` is the whole interface. Deliberately not "give me your rows" —
 * a source may compute its schedule any way it likes, and callers only ever
 * need the resulting charges.
 */
/**
 * A charge that is real but could not be put into the total.
 *
 * WHY THIS IS ON THE PORT AND NOT IN A SOURCE. Every source has the same
 * problem: `expectedByMonth` sums `amount` with no regard for currency, so a
 * charge with no rate to the reporting currency either gets added at par — the
 * 1:1 assumption `lib/money/currency.ts` says IN CAPITALS it exists to kill —
 * or it is dropped and the total silently understates. Property solved it by
 * dropping; subscriptions did not solve it at all and still added francs to a
 * euro total. Two sources, two answers, and a third source would have invented
 * a third.
 *
 * `netWorth` settled this shape already: `sumInBase` returns `{ total,
 * unconvertible }` and the screen names what is missing beside the figure. "A
 * TOTAL THAT LEFT SOMETHING OUT MUST SAY SO, beside the total" — the same rule,
 * one screen over.
 */
export type ExcludedCharge = {
  date: string;
  /** In its own currency, which is the whole reason it is here. */
  amount: number;
  currency: string;
  label: string;
  sourceId: string;
  ref: string;
  /** Readable, because it is rendered: "no rate for CHF is available". */
  reason: string;
  /** Which rung of the ladder it would have been in, so a scope's figure can say it is short. */
  scope: CommitmentScope;
};

/** What a source found: what it could put in the total, and what it could not. */
export type Expectations = {
  charges: ExpectedCharge[];
  excluded: ExcludedCharge[];
};

export type ExpectationSource = {
  id: string;
  /** Shown to the reader when explaining where a projection came from. */
  label: string;
  /**
   * Charges expected in `(from, to]`. `from` is normally today.
   *
   * Must return nothing on or before `from`: see rule 1. Must be cheap enough
   * to call on a page render — this runs inside the dashboard.
   *
   * EVERY CHARGE GOES IN ONE LIST OR THE OTHER. A source that finds money it
   * cannot convert must say so rather than drop it: dropped, it is invisible to
   * the reader and to every test, and the total is quietly wrong in a way
   * nothing can detect. That invariant is what makes the two lists worth having,
   * and it is asserted rather than assumed.
   */
  /**
   * ASYNC SINCE khipu-private#174, because both implementations convert. A source reads the
   * reader's base currency and the published rates before it can say what a
   * charge is worth, and both of those moved onto the port in that ticket —
   * `src/lib/planning/sources/subscriptions.ts` records why the reads sit above
   * the date walk rather than inside it, which is the shape khipu-private#153 established
   * and this only makes awaited.
   */
  expected(scope: Scope, from: string, to: string): Promise<Expectations>;
};
