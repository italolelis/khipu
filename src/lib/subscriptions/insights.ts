import { CYCLES, daysBetween, today, type Cycle } from "./cadence";
import { money } from "@/lib/format";
import { nextDecision, type Terms } from "./deadlines";

/* ---------------------------------------------------------------------------
   What to actually do about any of it.

   A list of subscriptions is a report. The only reason to keep one is to catch
   the four things that quietly cost money, and each has to arrive with a figure
   attached or it cannot be ranked against the rest of the app's advice — the
   standing rule here being that unrankable advice reads as nagging, and twelve
   amber badges is not advice.

   The four, in the order they cost people money:

     A DEADLINE PASSING — the notice period closing on a renewal, or a trial
     converting. Time-bound, so it outranks everything: a saving that expires on
     Thursday is worth more attention than a larger one that will still be there
     next month.

     A PRICE THAT MOVED — the classic silent leak. Nobody notices a service
     going from one price to a slightly higher one, and after three of those the
     annual cost has changed materially. Measured from the reader's own charges,
     so it is a fact rather than a claim.

     CHARGES THAT STOPPED — read the other way round from how it looks. This is
     usually a failed payment on something the reader still wants, not a bargain.

     PAYING MONTHLY FOR SOMETHING BILLED CHEAPER ANNUALLY — arithmetic on a
     figure the reader supplied, never a price fetched from anywhere.

   AND ONE THING THAT IS NOT A FINDING ABOUT MONEY: a commitment whose notice
   period nobody has recorded. That is a gap in the DATA, not in the finances,
   and the two are named differently on purpose. The app cannot warn about a
   deadline it was never told about, and pretending the absence of a warning
   means the absence of a deadline would be the worst thing on this page.
--------------------------------------------------------------------------- */

export type InsightKind =
  | "trial-ending"
  | "notice-due"
  | "price-rose"
  | "stopped"
  | "annual-cheaper"
  | "terms-unknown";

export type Insight = {
  kind: InsightKind;
  /** Null for findings about a set rather than one row, e.g. `terms-unknown`. */
  subscriptionId: number | null;
  ids: number[];
  title: string;
  detail: string;
  /**
   * The consequence, in the row's own currency. Per year unless the copy says
   * otherwise. Zero where the finding is not about an amount, which keeps it
   * out of the ranking's way rather than inventing a value for it.
   */
  impact: number;
  currency: string;
  /** Days until the decision must be made. Null when not time-bound. */
  daysLeft: number | null;
  tone: "warn" | "neg" | "default";
};

/** What insight generation needs of a stored subscription. */
export type Reviewable = Terms & {
  id: number;
  name: string;
  /** subscription | bill | insurance | membership | other */
  kind: string;
  currency: string;
  categoryId: string | null;
  cycle: Cycle;
  annualPrice: number | null;
  noticeDays: number;
  cancelUrl: string | null;
  /** From the charge history: the previous and current price, when they differ. */
  priceRose: { from: number; to: number; pct: number; on: string } | null;
  /** From the charge history: expected charges that never arrived. */
  overdueDays: number;
};

/** Deadlines further away than this are not yet a call to action. */
const DEADLINE_HORIZON_DAYS = 60;

/** Below this, a monthly-versus-annual difference is not worth a row. */
const MIN_SAVING = 5;

const yearly = (amount: number | null, cycle: Cycle) => (amount ?? 0) * CYCLES[cycle].perYear;

/* A SYMBOL, AND PENCE. These sentences used to print a bare `toFixed(2)` — "From
   17.99 to 19.99" — which broke "currency travels with every price", and was
   also the one amount privacy mode could not recognise, since a figure with no
   symbol is not an amount to `amountPattern()`. */
const amt = (n: number, currency: string) => money(n, currency, { decimals: true });

const day = (n: number) => (n === 1 ? "1 day" : `${n} days`);

export function reviewSubscriptions(subs: Reviewable[], asOf = today()): Insight[] {
  const out: Insight[] = [];

  for (const s of subs) {
    if (s.status === "ignored") continue;
    const decision = nextDecision(s, asOf);

    /* ---- time-bound ---- */

    if (decision && decision.basis === "trial" && decision.daysLeft <= DEADLINE_HORIZON_DAYS) {
      out.push({
        kind: "trial-ending",
        subscriptionId: s.id, ids: [s.id],
        title: `${s.name}: the trial ends in ${day(Math.max(0, daysBetween(asOf, decision.nextRenewal)))}`,
        detail: decision.daysLeft <= 0
          ? `Notice was due ${day(-decision.daysLeft)} ago, so the first charge of ${amt(decision.costOfMissing, s.currency)} is now expected on ${decision.nextRenewal}.`
          : `Cancel by ${decision.decideBy} to avoid the first charge of ${amt(decision.costOfMissing, s.currency)} on ${decision.nextRenewal}.`,
        impact: yearly(s.amount, s.cycle),
        currency: s.currency,
        daysLeft: decision.daysLeft,
        tone: "warn",
      });
      continue;
    }

    /* WHAT MAKES A DATE WORTH RAISING IS THE LOCK-IN, NOT THE NOTICE PERIOD.
       Measured against a real list, keying on `noticeDays > 0` put several monthly
       policies worth a few tens of euros at the top of the page — each with a notice date
       that recurs every month for ever — while YEARLY policies worth several
       times that stayed silent. The page was loudest about the things that did not
       matter.

       A yearly renewal with no notice period recorded still commits you for a
       year, so it qualifies too: the deadline is then the renewal date itself. */
    if (decision && decision.basis !== "rolling"
      && decision.lockInMonths > 1
      && decision.daysLeft <= DEADLINE_HORIZON_DAYS) {
      out.push({
        kind: "notice-due",
        subscriptionId: s.id, ids: [s.id],
        title: `${s.name}: decide by ${decision.decideBy}`,
        detail: [
          s.noticeDays > 0
            ? `Notice is ${day(s.noticeDays)}, so ${decision.decideBy} is the last day to stop the renewal on ${decision.renewsOn}.`
            : `It renews on ${decision.renewsOn} and no notice period is recorded, so that date is the last day to stop it.`,
          decision.nextStoppable
            ? ""
            : `The charge on ${decision.nextRenewal} can no longer be stopped — the notice period has already closed on it.`,
          `Missing it commits you for another ${decision.lockInMonths === 12 ? "year" : `${decision.lockInMonths} months`}, at ${amt(decision.costOfMissing, s.currency)}.`,
        ].filter(Boolean).join(" "),
        impact: decision.costOfMissing,
        currency: s.currency,
        daysLeft: decision.daysLeft,
        tone: decision.daysLeft <= 14 ? "neg" : "warn",
      });
    }

    /* ---- not time-bound ---- */

    if (s.priceRose && s.priceRose.pct > 0) {
      const extra = (s.priceRose.to - s.priceRose.from) * CYCLES[s.cycle].perYear;
      out.push({
        kind: "price-rose",
        subscriptionId: s.id, ids: [s.id],
        title: `${s.name} went up ${s.priceRose.pct.toFixed(0)}%`,
        detail: `From ${amt(s.priceRose.from, s.currency)} to ${amt(s.priceRose.to, s.currency)} on ${s.priceRose.on}. That is ${amt(extra, s.currency)} a year more than before, at the same service.`,
        impact: extra,
        currency: s.currency,
        daysLeft: null,
        tone: "warn",
      });
    }

    /* Read the other way round from how it looks: a subscription that stopped
       charging is more often a failed payment on something wanted than a
       cancellation nobody noticed. Stated as a question rather than good news. */
    if (s.status === "active" && s.overdueDays > CYCLES[s.cycle].days) {
      out.push({
        kind: "stopped",
        subscriptionId: s.id, ids: [s.id],
        title: `${s.name} has stopped charging`,
        detail: `Nothing has arrived for ${day(s.overdueDays)} past when it was due. If you did not cancel it, the payment may have failed — which usually ends the service rather than the billing.`,
        impact: yearly(s.amount, s.cycle),
        currency: s.currency,
        daysLeft: null,
        tone: "warn",
      });
    }

    /* Arithmetic on a figure the reader looked up. No plan catalogue is shipped
       and none is fetched: a stale price list would have the app claim a saving
       that no longer exists, which is a confident wrong number about money. */
    if (s.annualPrice !== null && s.cycle !== "yearly" && s.amount !== null) {
      const saving = yearly(s.amount, s.cycle) - s.annualPrice;
      if (saving >= MIN_SAVING) {
        out.push({
          kind: "annual-cheaper",
          subscriptionId: s.id, ids: [s.id],
          title: `${s.name} is cheaper billed yearly`,
          detail: `${amt(yearly(s.amount, s.cycle), s.currency)} a year at the ${CYCLES[s.cycle].label.toLowerCase()} price, against the ${amt(s.annualPrice, s.currency)} you recorded for a year up front. Switching saves ${amt(saving, s.currency)} a year — worth checking the notice period first, because paying a year ahead is a year of commitment.`,
          impact: saving,
          currency: s.currency,
          daysLeft: null,
          tone: "default",
        });
      }
    }
  }

  /* ---- findings about the set, not a row ---- */

  const live = subs.filter((s) => s.status === "active" || s.status === "trial");

  /* THE "DUPLICATE SERVICES" CHECK WAS BUILT AND THEN REMOVED.
     It grouped live commitments by category and asked whether they overlapped.
     Against real data five of the eight findings on the page were suddenly "3
     commitments in one category" — because a category here is a SPENDING BUCKET
     ("Utilities", "Insurance"), not a service taxonomy. Three things in
     Utilities is not a duplicate, it is a household.

     The app cannot know whether two services do the same job, and inventing a
     signal from the nearest available field pushed three genuine price rises
     below five rows of noise. Twelve amber badges is not advice, and the fix for
     a finding that cannot be made trustworthy is to not make it. */

  /* A GAP IN THE DATA, NAMED AS ONE. The app cannot warn about a notice period
     nobody recorded, and silence here must not be read as "there is no
     deadline" — which is exactly how it would be read if this row were absent. */
  const unknown = live.filter((s) => s.noticeDays === 0 && s.kind !== "subscription");
  if (unknown.length) {
    out.push({
      kind: "terms-unknown",
      subscriptionId: null,
      ids: unknown.map((s) => s.id),
      title: `${unknown.length} commitment${unknown.length === 1 ? "" : "s"} with no notice period recorded`,
      detail: `${unknown.map((s) => s.name).join(", ")}. A bank statement shows money leaving and nothing about the contract, so nobody has told the app when notice is due — and no warning here does not mean no deadline. It is on the contract or the provider's account page; adding it once is what makes the deadline appear.`,
      impact: 0,
      currency: unknown[0]!.currency,
      daysLeft: null,
      tone: "default",
    });
  }

  /* A DEADLINE OUTRANKS AN AMOUNT. A saving that expires on Thursday deserves
     the reader's attention before a larger one that will still be there next
     month, so anything time-bound sorts first and by how little time is left. */
  return out.sort((a, b) => {
    if (a.daysLeft !== null && b.daysLeft !== null) return a.daysLeft - b.daysLeft;
    if (a.daysLeft !== null) return -1;
    if (b.daysLeft !== null) return 1;
    return b.impact - a.impact;
  });
}
