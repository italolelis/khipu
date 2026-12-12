import { addMonths, isIsoDate } from "@/lib/holding-period";
import { inPlanYears } from "@/lib/input-bounds";
import { readPace, type Pace, type PaceCredit } from "./pace";
import { allocate, type CashContext, type Reach, type SetReach } from "./reach";

/* ---------------------------------------------------------------------------
   What a Goal is worth so far, and why sometimes it cannot be said.

   PURE, AND THAT IS THE POINT. Every figure this section shows is arithmetic
   over recorded facts, and arithmetic is the thing this app refuses to let a
   model do. Keeping it here — no `Scope`, no database, no clock of its own —
   means the whole reading is assertable from literals, which is how the harder
   cases coming after this one (required funding, one surplus across competing
   Goals) can be pinned without a fixture.

   PROGRESS IS NEVER STORED. `goals.current` used to be a column and it was a
   rollup: a number kept beside the money it describes, free to drift a little
   further every month nobody reconciled it. The grain rule exists for exactly
   this shape. A Goal names its Funding source and progress is read from it, so
   the two cannot disagree.

   AND A GOAL WITH NO FUNDING SOURCE HAS NO PROGRESS — not a progress of zero.
   Zero is a measurement: it says the app looked and found nothing set aside.
   The absence of a link is not that, and `Stat`'s withheld affordance exists to
   keep the two apart.

   WHAT UNCONVERTIBLE DOES HERE follows the glossary rather than inventing a
   third answer: never added at par, reported separately, and named both on the
   total it is missing from and on the thing that holds it. So a Goal funded by
   two accounts, one of which has no rate, states the progress it can and names
   what is missing from it — the treatment `netWorth` already gives.
--------------------------------------------------------------------------- */

/** A funding account, already converted by the caller. */
export type FundingAccount = {
  id: string;
  name: string;
  currency: string;
  /** In the account's own currency, or null when no balance is known for it. */
  balance: number | null;
  /**
   * In the reporting currency, or null when there is no balance or no rate for the day.
   *
   * NULL RATHER THAN A FALLBACK, and the caller must not substitute one. The
   * two honest answers to "what is this worth in euros" are a number and "I do
   * not know"; a 1:1 assumption is the third, and it is the one that overstated
   * net worth by twelve per cent of those balances with nothing on screen to
   * suggest anything was wrong.
   */
  baseBalance: number | null;
};

export type GoalInput = {
  id: string;
  name: string;
  /** Always in the reporting currency. */
  target: number;
  /** `YYYY-MM-DD`, absent for an open-ended Goal. */
  targetDate?: string;
  funding: FundingAccount[];
  /**
   * Every credit into the Funding source, for Pace. Undefined when the caller did
   * not read them, which `readPace` answers differently from an empty list.
   */
  credits?: PaceCredit[];
  /** The earliest transaction in the Funding source, `YYYY-MM-DD`; Pace cuts its window to it. */
  firstTransaction?: string | null;
};

/** A funding account that could not be converted, named on the Goal that holds it. */
export type UnconvertibleFunding = {
  name: string;
  currency: string;
  balance: number;
};

export type GoalReading = {
  id: string;
  name: string;
  target: number;
  targetDate?: string;
  /** Progress in the reporting currency, or null when it cannot be stated. */
  progress: number | null;
  /**
   * Why there is no figure. Present exactly when `progress` is null, and phrased
   * to be shown to the reader rather than logged.
   */
  withheld: string | null;
  /**
   * The accounts funding this Goal, in the order given.
   *
   * ID AND NAME, because both callers need a different one and deriving the
   * missing half at the call site means a second lookup table living next to a
   * view. The edit form reopens on ids; the card names them.
   */
  fundedBy: Array<{ id: string; name: string }>;
  /** Funding accounts left out of `progress` because no rate was available. */
  unconvertible: UnconvertibleFunding[];
  /** Names of funding accounts left out of `progress` because no balance is known. */
  unknownBalance: string[];

  /**
   * What is still to go, in the reporting currency.
   *
   * Withheld when progress is: subtracting from an unknown gives an unknown, and
   * printing the whole target as "still to go" would claim the reader has saved
   * nothing. Never negative — a Goal past its target has nothing left, not a
   * negative distance.
   */
  remaining: Remaining;
  /**
   * What must go in each month from today to land on the date, or why it cannot
   * be said.
   *
   * A UNION RATHER THAN TWO OPTIONAL FIELDS, which is the shape `Performance.mwr`
   * already settled and AGENTS.md names in as many words. As a nullable figure
   * beside a nullable reason the caller has to write a fallback for "neither",
   * a case that cannot happen — and "exactly one of the two" stops being
   * something a test checks and becomes something the type holds.
   *
   * WITHHELD RATHER THAN ZEROED, always. Zero here reads as "this needs nothing
   * from you", which is a claim, and for an overdue Goal it is the opposite of
   * the truth.
   */
  funding: RequiredFunding;
  /** What has actually been arriving in the Funding source, over a stated window. See `./pace`. */
  pace: Pace;
  /**
   * Whether the Goal fits its share of the one surplus. A property of the SET, so
   * it is filled in by `allocate` once every Goal has been read. See `./reach`.
   */
  reach: Reach;
  /** Progress has reached the target. */
  met: boolean;
  /** The target date has passed and the target was not reached. */
  overdue: boolean;
};

/** What is left to go, or why that cannot be said. Never both, never neither. */
export type Remaining = { amount: number } | { withheld: string };

/**
 * A monthly figure and the horizon it is spread over, or why there is none.
 *
 * THE MONTHS TRAVEL WITH THE RATE because the rate is meaningless without them:
 * "€500 a month" is a different commitment over three months than over thirty,
 * and a caller that had to fetch the horizon from a second field could render
 * one without the other.
 */
export type RequiredFunding =
  | { perMonth: number; months: number }
  | { withheld: string };

export type GoalPlan = {
  goals: GoalReading[];
  /**
   * Progress summed across every Goal that has a figure.
   *
   * SAFE TO SUM ONLY BECAUSE AN ACCOUNT FUNDS AT MOST ONE GOAL. Two Goals
   * pointing at one savings account would each report its whole balance as
   * their own progress, and this total would then count the same money twice —
   * both figures individually plausible and the sum quietly wrong. The database
   * refuses the second link rather than leaving it as a rule to remember.
   */
  totalProgress: number;
  /** Targets summed across every Goal, whether or not its progress is known. */
  totalTarget: number;
  /**
   * Goals whose figure is missing from `totalProgress`, in whole or in part.
   *
   * PARTIAL COUNTS AS MISSING, and that was a real hole. A Goal funded by two
   * accounts, one of which has no rate, reported the half it could and appeared
   * nowhere near the total — so the total was short by the other half with
   * nothing on screen saying so. The glossary's rule for Unconvertible is that
   * it is named "both on the total it is missing from and on the thing that
   * holds it", and only the second half was being done.
   */
  excluded: Array<{ id: string; name: string; reason: string; partial: boolean }>;
  /** Whether the set fits one surplus, the emergency fund first, and what breaks first. */
  reach: SetReach;
};

export const NO_FUNDING_SOURCE =
  "no funding source yet — link the account this is saved in and the progress reads itself";

/**
 * What a Goal has behind it, what it still needs, and what the set comes to.
 *
 * `today` IS A PARAMETER AND NOT A CALL TO THE CLOCK. Every figure below that
 * involves a date is then assertable from literals, and none of the tests rot
 * as the year turns — which matters more here than usual, because the cases
 * worth pinning are the boundaries: the day the target falls due, the day after,
 * and the month it lands in.
 */
export function planGoals(goals: GoalInput[], today: string, cash?: CashContext): GoalPlan {
  const allocated = allocate(goals.map((g) => read(g, today)), cash);
  const readings = allocated.goals;
  return {
    goals: readings,
    reach: allocated.set,
    totalProgress: readings.reduce((sum, g) => sum + (g.progress ?? 0), 0),
    totalTarget: readings.reduce((sum, g) => sum + g.target, 0),
    excluded: readings
      .filter((g) => g.progress === null || g.unconvertible.length + g.unknownBalance.length > 0)
      .map((g) => ({
        id: g.id,
        name: g.name,
        reason: g.withheld ?? partlyMissing(g.unconvertible, g.unknownBalance),
        partial: g.progress !== null,
      })),
  };
}

/** Why a Goal that DOES have a figure is still short of one. */
function partlyMissing(unconvertible: UnconvertibleFunding[], unknownBalance: string[]): string {
  return `${leftOut(unconvertible, unknownBalance)}, so what is in there is missing from this figure`;
}

/** Which funding accounts are not counted, and why. */
function leftOut(unconvertible: UnconvertibleFunding[], unknownBalance: string[]): string {
  const gaps: string[] = [];
  if (unknownBalance.length > 0) {
    gaps.push(`${unknownBalance.join(", ")} left out — no balance is known`);
  }
  if (unconvertible.length > 0) {
    const currencies = [...new Set(unconvertible.map((a) => a.currency))].join(", ");
    gaps.push(`${unconvertible.map((a) => a.name).join(", ")} left out — no exchange rate for ${currencies}`);
  }
  return gaps.join("; ");
}

function read(goal: GoalInput, today: string): Omit<GoalReading, "reach"> {
  const fundedBy = goal.funding.map((a) => ({ id: a.id, name: a.name }));
  const pace = readPace(goal.funding.map((a) => a.id), goal.credits, today, goal.firstTransaction);
  const unconvertible = goal.funding.flatMap((a) => a.balance !== null && a.baseBalance === null
    ? [{ name: a.name, currency: a.currency, balance: a.balance }]
    : []);
  const unknownBalance = goal.funding.filter((a) => a.balance === null).map((a) => a.name);

  if (goal.funding.length === 0) {
    return {
      ...base(goal), progress: null, withheld: NO_FUNDING_SOURCE, fundedBy, unconvertible,
      unknownBalance, pace,
      ...unmeasured(),
    };
  }

  /* EVERY ACCOUNT LEFT OUT IS NOT THE SAME AS NO ACCOUNTS, and it gets its
     own sentence. Falling through to a progress of 0 here would report a Goal
     with money in it as having none, which is the more dangerous of the two
     wrong answers — it reads as a measurement. */
  if (unconvertible.length + unknownBalance.length === goal.funding.length) {
    return {
      ...base(goal),
      progress: null,
      withheld: `${leftOut(unconvertible, unknownBalance)}, so there is nothing to measure progress from`,
      fundedBy,
      unconvertible,
      unknownBalance,
      pace,
      ...unmeasured(),
    };
  }

  const progress = goal.funding.reduce((sum, a) => sum + (a.baseBalance ?? 0), 0);
  return {
    ...base(goal),
    progress,
    withheld: null,
    fundedBy,
    unconvertible,
    unknownBalance,
    pace,
    ...funding(goal, progress, today),
  };
}

function base(goal: GoalInput) {
  return {
    id: goal.id, name: goal.name, target: goal.target, targetDate: goal.targetDate,
  };
}

/**
 * The funding half of a Goal whose progress could not be stated.
 *
 * SUBTRACTING FROM AN UNKNOWN GIVES AN UNKNOWN. Printing the whole target as
 * "still to go" would be a claim that the reader has saved nothing toward it,
 * which is the same confident zero the progress figure refuses to print.
 */
function unmeasured() {
  const withheld = "what is saved here is not known, so neither is what is left to go";
  return {
    remaining: { withheld }, funding: { withheld }, met: false, overdue: false,
  };
}

/**
 * How many payments fall between `today` and `until`, counting the last one.
 *
 * NOT A COUNT OF WHOLE MONTHS, despite what an earlier name here claimed. Eleven
 * whole months plus three weeks is TWELVE payments, not eleven: flooring would
 * spread the money over a period ending before the date does, and the reader
 * would arrive short. The last part-month is a payment like any other.
 *
 * COUNTED BY THE CALENDAR, NOT BY DIVIDING DAYS. A year is 365 days and 365/30
 * is 12.17, which makes every monthly figure quietly too small — and quietly is
 * the problem, because the answer stays plausible. Walking months also gets
 * month-end clamping right: 31 January to 28 February is one payment, not two.
 */
function paymentsUntil(today: string, until: string): number {
  if (until <= today) return 0;
  let whole = 0;
  while (addMonths(today, whole + 1) <= until) whole++;
  return addMonths(today, whole) < until ? whole + 1 : whole;
}

/** What is left, and what it costs a month. */
function funding(goal: GoalInput, progress: number, today: string) {
  const left = Math.max(0, goal.target - progress);
  const met = left === 0;

  /* MET BEATS OVERDUE. Reaching the target late is still reaching it, and
     flagging both would put a warning on a Goal with nothing left to do. */
  const overdue = !met && goal.targetDate !== undefined && goal.targetDate < today;

  const remaining = { amount: left };
  const withhold = (withheld: string) => ({ remaining, funding: { withheld }, met, overdue });

  if (met) return withhold("target reached — nothing more is needed");
  if (goal.targetDate === undefined) {
    return withhold("no target date, so there is no period to spread this over");
  }
  /* A DATE FROM BEFORE THE BOUND EXISTED. `saveGoal` refuses these now; one already
     stored would walk the calendar to it (see `paymentsUntil`). */
  if (!isIsoDate(goal.targetDate) || !inPlanYears(goal.targetDate)) {
    return withhold("the target date is outside the years Khipu plans for, so there is no period to spread this over");
  }
  if (overdue) {
    return withhold("the target date has passed, so there are no months left to spread this over");
  }

  /* AT LEAST ONE PAYMENT. `paymentsUntil` returns zero only when the date is
     today, which is still a day the reader can pay on — and dividing by zero
     would produce Infinity, rendering either as a symbol nobody expects or as a
     rounded number nobody questions. The honest answer for a Goal due today is
     the whole remainder, due now. */
  const months = Math.max(1, paymentsUntil(today, goal.targetDate));
  return { remaining, funding: { perMonth: left / months, months }, met, overdue };
}
