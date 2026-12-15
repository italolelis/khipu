import { CYCLES, addCycle, addDays, daysBetween, today, type Cycle } from "./cadence";
import { addMonths } from "@/lib/holding-period";

/* ---------------------------------------------------------------------------
   The date you stop having a choice.

   THIS IS THE FEATURE. Every subscription tracker prints the renewal date, and
   the renewal date is not actionable — by the time it arrives the decision has
   already been made for you. What matters is

       renewal − notice period

   which for a German contract with a three-month Kündigungsfrist is a season
   earlier than anything printed on the invoice, and which nothing the reader
   receives from anyone ever states.

   THREE CONSEQUENCES, and each is a thing the app can say that a bank cannot.

   1. THE NEXT RENEWAL IS OFTEN ALREADY UNSTOPPABLE. A monthly subscription with
      30 days' notice, billing in twelve days, cannot be stopped before it bills
      again. Printing that renewal beside a "cancel" prompt would be a small lie.
      So the first renewal the reader can STILL prevent is computed and shown, and
      the imminent one is labelled as already committed. That distinction is the
      whole difference between information and advice.

   2. MISSING THE DATE HAS A PRICE, and it is a full further term. On a yearly
      contract that is twelve months of a thing you decided you did not want. It
      is quantified so this can be ranked against every other action in the app,
      which is the standing rule here: unrankable advice reads as nagging.

   3. A MINIMUM TERM MOVES THE DEADLINE, and moves it in the direction that
      hurts. A contract cancellable only at a term boundary is not cancellable
      next month, and telling someone otherwise would be a confidently wrong
      statement about their own money.

   Everything here is pure and takes `asOf`, so a test asserts on a fixed date
   rather than on whatever day the suite runs.
--------------------------------------------------------------------------- */

/* THE LARGEST NOTICE AND TERM A CONTRACT HAS. Beyond a year's notice or ten years' term
   "notice" and "term" no longer describe a contract: the longest in the wild are
   multi-year telecom and gym terms (two to three years) and German insurance notice of
   three months. Both caps are the ones the researched path has always applied
   (`validateTerms`), now shared with the hand-written one.

   They are also what keeps the arithmetic below inside the Date range: a value of a
   billion days makes `toISOString` throw, and the throw escapes `computeSubscriptions`
   into every page that lists subscriptions. A row stored before the bound existed is
   therefore read as "no deadline", never as a crash. */
export const MAX_NOTICE_DAYS = 365;
export const MAX_TERM_MONTHS = 120;

/** What the deadline arithmetic needs. A subset of the stored row. */
export type Terms = {
  amount: number | null;
  cycle: Cycle;
  /** A date a charge is known to have landed on, from history or by hand. */
  anchorOn: string | null;
  startedOn: string | null;
  noticeDays: number;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean;
  /** `monthly` | `term` | `none` — what happens when the minimum term runs out. */
  rollover?: string;
  trialEndsOn: string | null;
  trialAmount: number | null;
  status: string;
};

export type Decision = {
  /** The next charge or renewal, whether or not it can still be stopped. */
  nextRenewal: string;
  /** False when the notice period has already closed on `nextRenewal`. */
  nextStoppable: boolean;
  /** The first renewal that CAN still be stopped. */
  renewsOn: string;
  /** The last day to give notice for `renewsOn`. The date that matters. */
  decideBy: string;
  /** Negative would mean the deadline has passed; it never does — see below. */
  daysLeft: number;
  /** One further term, if the deadline is missed. */
  costOfMissing: number;
  /**
   * HOW LONG YOU ARE STUCK IF YOU MISS THE DATE. The number that decides whether
   * this is a deadline at all.
   *
   * The old test was `noticeDays > 0`, and against real data it got the page
   * exactly backwards: the loudest alerts were monthly policies worth a few tens
   * of euros whose notice date recurs every month for ever, while yearly policies
   * worth several times that sat silent. Missing a monthly notice costs one month and you
   * can leave the next; missing a yearly one costs a YEAR.
   *
   * So the question is never "is there a notice period", it is "what does
   * missing this commit me to". One month is not a deadline. Twelve is.
   */
  lockInMonths: number;
  /**
   * Which clock this is measured against, so the UI can explain itself.
   *
   * `rolling` is the one that changed the design. A contract past its minimum
   * term, cancellable monthly, technically has a notice date every month for
   * ever — and presenting each of those as a deadline is nagging, not advice.
   * There is no cliff: leave in September instead of August and it costs one
   * month, not a term. The UI says so instead of counting down.
   */
  basis: "trial" | "term" | "billing" | "rolling";
};

/** Renewals to look ahead before giving up. Twenty years of yearly billing. */
const HORIZON = 260;

/**
 * Every renewal date from the anchor onward, lazily enough.
 *
 * Term renewals step by the minimum term rather than the billing cycle: a
 * twelve-month contract billed monthly renews once a year and bills twelve
 * times, and confusing the two produces a deadline eleven months wrong.
 */
function renewals(t: Terms, asOf: string): { dates: string[]; basis: Decision["basis"] } {
  const anchor = t.anchorOn ?? t.startedOn;
  if (!anchor) return { dates: [], basis: "billing" };

  if (t.cancelAtTermOnly && t.minTermMonths && t.startedOn) {
    const firstTermEnds = addMonths(t.startedOn, t.minTermMonths);
    const rollover = t.rollover ?? "monthly";

    /* STILL INSIDE THE INITIAL TERM: this is a real cliff, and the only one most
       contracts ever have. Miss it and the cost is a further full term. */
    if (firstTermEnds > asOf) {
      const dates = [firstTermEnds];
      // What comes after depends on the rollover, and only matters if notice for
      // the cliff has already closed.
      if (rollover === "term") {
        for (let i = 2; i <= HORIZON && dates.length < 4; i++) {
          dates.push(addMonths(t.startedOn, t.minTermMonths * i));
        }
      } else if (rollover !== "none") {
        let d = firstTermEnds;
        while (dates.length < 4) { d = addCycle(d, t.cycle); dates.push(d); }
      }
      return { dates, basis: "term" };
    }

    /* THE TERM HAS ALREADY RUN OUT. What happens now is the whole point of
       recording the rollover. */
    if (rollover === "term") {
      // Genuinely renews for another full term, so the cliff repeats.
      const dates: string[] = [];
      for (let i = 1; i <= HORIZON && dates.length < 4; i++) {
        const d = addMonths(t.startedOn, t.minTermMonths * i);
        if (d > asOf) dates.push(d);
      }
      return { dates, basis: "term" };
    }
    if (rollover === "none") return { dates: [], basis: "term" };
    // Rolling: ordinary billing dates, but not a deadline. See `basis`.
    return { dates: billingDates(anchor, t.cycle, asOf), basis: "rolling" };
  }

  return { dates: billingDates(anchor, t.cycle, asOf), basis: "billing" };
}

/** The next few billing dates strictly after `asOf`. */
function billingDates(anchor: string, cycle: Cycle, asOf: string): string[] {
  const dates: string[] = [];
  let d = anchor;
  for (let i = 0; i < HORIZON && dates.length < 4; i++) {
    d = addCycle(d, cycle);
    if (d > asOf) dates.push(d);
  }
  return dates;
}


/**
 * The commitment you take on by missing the date, in months.
 *
 * Normally one billing cycle: miss a yearly renewal and you have bought another
 * year. A minimum term only lengthens it where the contract genuinely re-locks —
 * under `rollover: "monthly"` (the German default since 2022) missing the
 * term-end notice drops you into a monthly arrangement, so it costs a month like
 * anything else. That the law removed most cliffs is the point; the app should
 * stop pretending they are still there.
 */
function lockInMonths(t: Terms, basis: Decision["basis"]): number {
  const cycleMonths = 12 / CYCLES[t.cycle].perYear;
  if (basis === "term" && t.minTermMonths && (t.rollover ?? "monthly") === "term") {
    return t.minTermMonths;
  }
  return cycleMonths;
}

/** What one further term costs: a term's worth of charges, not one charge. */
function termCost(t: Terms, basis: Decision["basis"]): number {
  const amount = t.amount ?? 0;
  /* Only a real term costs a term. Past the minimum term on a rolling contract,
     leaving a month later costs ONE MONTH — and quoting two years there would
     be the most alarming wrong number on the page. */
  if (basis === "term" && t.minTermMonths) {
    return amount * (CYCLES[t.cycle].perYear * (t.minTermMonths / 12));
  }
  return amount;
}

/**
 * The next decision this commitment demands, or null if it demands none.
 *
 * Null for an ended or ignored row, and for one with no anchor to count from —
 * a subscription whose billing date is unknown cannot have a deadline computed,
 * and inventing one would be worse than the blank the UI shows instead.
 */
export function nextDecision(t: Terms, asOf = today()): Decision | null {
  if (t.status === "ended" || t.status === "ignored") return null;
  /* Terms no contract has give no deadline: an invented one would be worse than the blank. */
  if (!(t.noticeDays <= MAX_NOTICE_DAYS) || (t.minTermMonths ?? 0) > MAX_TERM_MONTHS) return null;

  /* A TRIAL IS ITS OWN DEADLINE, and it outranks the billing cycle. The trial
     end date is when the reader starts paying, so it is the moment a decision
     is actually required — and the cost of missing it is the first real charge,
     not a further term of something already being paid for. */
  if (t.trialEndsOn && t.trialEndsOn >= asOf) {
    const decideBy = addDays(t.trialEndsOn, -t.noticeDays);
    return {
      nextRenewal: t.trialEndsOn,
      nextStoppable: decideBy >= asOf,
      renewsOn: t.trialEndsOn,
      decideBy,
      daysLeft: daysBetween(asOf, decideBy),
      costOfMissing: t.amount ?? 0,
      // A trial is always a decision: it is the moment you start paying at all.
      lockInMonths: Math.max(12 / CYCLES[t.cycle].perYear, 2),
      basis: "trial",
    };
  }

  const { dates, basis } = renewals(t, asOf);
  if (!dates.length) return null;

  const nextRenewal = dates[0]!;
  /* THE FIRST RENEWAL STILL WITHIN REACH. With a notice period longer than the
     billing cycle this is not the next one — a monthly subscription needing 30
     days' notice and billing in twelve days cannot be stopped before it bills
     again, and saying it can is the failure this loop exists to prevent. */
  const reachable = dates.find((d) => addDays(d, -t.noticeDays) >= asOf);
  const renewsOn = reachable ?? dates.at(-1)!;
  const decideBy = addDays(renewsOn, -t.noticeDays);

  return {
    nextRenewal,
    nextStoppable: addDays(nextRenewal, -t.noticeDays) >= asOf,
    renewsOn,
    decideBy,
    daysLeft: daysBetween(asOf, decideBy),
    costOfMissing: termCost(t, basis),
    lockInMonths: lockInMonths(t, basis),
    basis,
  };
}

/** When the minimum term runs out, if there is one and it has not. */
export function committedUntil(t: Terms, asOf = today()): string | null {
  if (!t.minTermMonths || !t.startedOn || t.minTermMonths > MAX_TERM_MONTHS) return null;
  const end = addMonths(t.startedOn, t.minTermMonths);
  return end > asOf ? end : null;
}

/* ------------------------------ forward view ---------------------------- */

export type ForecastMonth = {
  /** YYYY-MM */
  month: string;
  /** Charges expected, in the base currency. */
  total: number;
  charges: Array<{ subscriptionId: number; name: string; date: string; amount: number }>;
};

/** What a commitment looks like to the forecast. */
export type Forecastable = Terms & { id: number; name: string; amount: number | null };

/**
 * The next `months` months of committed charges.
 *
 * A FORECAST, LABELLED AS ONE. Every date here is predicted from a rhythm and
 * none of it has happened, which is why it never appears in cashflow beside
 * figures that did. The value is the question no report in the app can answer
 * today: of next month's money, how much is already spoken for before anything
 * is decided.
 *
 * A trial contributes its trial amount until it converts and the full amount
 * afterwards, because a forecast that bills a free trial is wrong in the
 * direction that makes the reader distrust the total.
 */
export function forecast(subs: Forecastable[], months = 12, asOf = today()): ForecastMonth[] {
  const out: ForecastMonth[] = [];
  const from = asOf;
  const to = addMonths(asOf, months);

  const buckets = new Map<string, ForecastMonth>();
  for (let i = 0; i < months; i++) {
    const month = addMonths(`${asOf.slice(0, 8)}01`, i).slice(0, 7);
    const bucket: ForecastMonth = { month, total: 0, charges: [] };
    buckets.set(month, bucket);
    out.push(bucket);
  }

  for (const s of subs) {
    if (s.status === "ended" || s.status === "ignored") continue;
    const anchor = s.anchorOn ?? s.startedOn;
    if (!anchor || s.amount === null) continue;

    let d = anchor;
    for (let i = 0; i < 600 && d <= to; i++) {
      if (d > from) {
        const bucket = buckets.get(d.slice(0, 7));
        if (bucket) {
          // Still inside the trial: the trial price is what leaves the account.
          const inTrial = s.trialEndsOn !== null && s.trialEndsOn !== undefined && d <= s.trialEndsOn;
          const amount = inTrial ? (s.trialAmount ?? 0) : s.amount;
          bucket.charges.push({ subscriptionId: s.id, name: s.name, date: d, amount });
          bucket.total += amount;
        }
      }
      d = addCycle(d, s.cycle);
    }
  }

  for (const bucket of out) bucket.charges.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}
