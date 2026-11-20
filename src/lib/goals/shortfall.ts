import { fundingFactor, type Projection, type ProjectionRefusal } from "./projection";
import type { StateIncomeItem } from "./state-income";

/* ---------------------------------------------------------------------------
   The SHORTFALL (khipu-private#66): the income the reader wants in retirement, less the
   income provision would generate, in TODAY'S MONEY.

   PURE, LIKE `projectPot` BESIDE IT, and it takes that function's RESULT rather
   than the provision: the pot is never recomputed here, so the two cannot
   disagree, and a refusal there is a refusal here with the same reason.
   `basis: "todays-money"` is carried as data because the pot is in today's
   money (a real return) and the target is what the reader says they want to
   spend today; the two are comparable only because of that.

   THE ONE MODELLING CHOICE is turning a pot into a yearly income, and it is a
   single stated assumption, a SUSTAINABLE WITHDRAWAL RATE: a percentage of the
   pot drawn each year. 4% is the conventional default (the "4% rule", from US
   historical studies of 30-year retirements) and nothing more; it is returned
   beside the figure and the reader can change it. Drawdown strategy, annuity
   pricing and tax are out of scope (khipu-private#55) and no hint of them is modelled here.

   THE FORMULA, per year:
     fromPot   = pot * withdrawalRate / 100
     fromState = sum of state entitlements, in the reporting currency, whose
                 `startsOn` is on or before the retirement date
     gap       = targetMonthlyIncome * 12 - fromPot - fromState

   A STATE ENTITLEMENT NOT STARTED BY THE RETIREMENT DATE IS NAMED, NOT COUNTED:
   it is not income on the first day of retirement. One in another currency is
   named and left out too. One in another currency is converted at the LATEST rate
   (`stateIncomeFrom`: an amount in today's money is valued today, so today's rate
   is the right one, and the view says it was converted). One with NO RATE
   withholds the shortfall: leaving it out would quietly state a larger gap than
   the reader's own entitlements justify.

   A SURPLUS IS A SURPLUS. A negative gap would read as a shortfall of less than
   nothing; the result is a different `kind`, with a non-negative amount.

   IT WITHHOLDS rather than guess: no target (assuming one would be inventing
   what the reader wants), a withdrawal rate that is not a positive rate, and
   any refusal of the projection, passed through with its own reason. State
   income never rescues a refused pot: that is a figure from a partial picture.
--------------------------------------------------------------------------- */

/** The conventional sustainable withdrawal rate, in percent a year. A default, not a law. */
export const DEFAULT_WITHDRAWAL_RATE = 4;

export type ShortfallAssumptions = {
  /** What the reader wants each month in retirement, today's money. Zero or NaN means none set. */
  targetMonthlyIncome: number;
  /** Percent of the pot drawn a year. 4 means 4%. */
  withdrawalRate: number;
};

export type ShortfallWithheld = "no-target" | "bad-assumption" | "state-unconvertible" | ProjectionRefusal;

type Counted = {
  targetPerYear: number;
  /** What the pot yields a year at the withdrawal rate. */
  fromPot: number;
  /** State income a year that has started by the retirement date, reporting currency. */
  fromState: number;
  stateItems: StateIncomeItem[];
  /** Entitlements that start after the retirement date: named, not counted. */
  notStarted: StateIncomeItem[];
  /** Counted entitlements paid in another currency, converted at the latest rate: the view says so. */
  converted: StateIncomeItem[];
  assumptions: ShortfallAssumptions;
  retirementDate: string;
  basis: "todays-money";
};

export type Shortfall =
  | (Counted & { kind: "shortfall"; perYear: number; perMonth: number })
  | (Counted & { kind: "surplus"; perYear: number; perMonth: number })
  | { kind: "withheld"; reason: ShortfallWithheld; why: string; assumptions: ShortfallAssumptions };

export function shortfallAgainstTarget(input: {
  projection: Projection;
  /** Every recorded entitlement, with its currency; this function does the dating. */
  stateItems: StateIncomeItem[];
  currency: string;
  assumptions: ShortfallAssumptions;
}): Shortfall {
  const { projection, stateItems, currency, assumptions } = input;
  const { targetMonthlyIncome, withdrawalRate } = assumptions;
  const withhold = (reason: ShortfallWithheld, why: string): Shortfall =>
    ({ kind: "withheld", reason, why, assumptions });

  if (!Number.isFinite(targetMonthlyIncome) || targetMonthlyIncome <= 0) {
    return withhold("no-target", "no target retirement income is set, and one is not assumed for you");
  }
  if (!Number.isFinite(withdrawalRate) || withdrawalRate <= 0) {
    return withhold("bad-assumption", "the withdrawal rate is not a positive percentage of the pot");
  }
  if (projection.kind === "refused") {
    return withhold(projection.reason, `the pot is not projected: ${projection.why}`);
  }

  const { retirementDate } = projection.assumptions;
  const started = stateItems.filter((i) => i.startsOn <= retirementDate);
  const notStarted = stateItems.filter((i) => i.startsOn > retirementDate);
  /* NEVER A PARTIAL PICTURE: an entitlement that has started and cannot be put in
     the reporting currency makes the gap unknowable, not larger. */
  const unconvertible = started.filter((i) => i.perYearBase === null);
  if (unconvertible.length > 0) {
    return withhold("state-unconvertible",
      `${unconvertible.map((i) => `${i.name} (${i.currency})`).join(", ")} cannot be stated in ${currency}, `
      + "because no exchange rate is available, and a gap worked out without it would be a partial picture");
  }

  const targetPerYear = targetMonthlyIncome * 12;
  const fromPot = projection.pot * withdrawalRate / 100;
  const fromState = started.reduce((s, i) => s + i.perYearBase!, 0);
  const gap = targetPerYear - fromPot - fromState;

  const counted: Counted = {
    targetPerYear, fromPot, fromState, stateItems: started, notStarted,
    converted: started.filter((i) => i.currency !== currency),
    assumptions, retirementDate, basis: "todays-money",
  };
  return gap > 0
    ? { kind: "shortfall", ...counted, perYear: gap, perMonth: gap / 12 }
    /* `0 - gap`, not `-gap`: a gap of exactly zero would otherwise be negative zero. */
    : { kind: "surplus", ...counted, perYear: 0 - gap, perMonth: (0 - gap) / 12 };
}

/**
 * THE EXTRA MONTHLY CONTRIBUTION THAT CLOSES A SHORTFALL BY THE RETIREMENT DATE (khipu-private#294).
 *
 * NO SECOND FORMULA. A gap of `perYear` is closed by a pot larger by
 * `perYear / (withdrawalRate / 100)`, the inverse of this file's `fromPot`; and a
 * contribution `c` adds `c * fundingFactor(realReturn, months)` to the pot, which is
 * the projection's own compounding at its own real return. It is ON TOP of whatever
 * funding the projection already assumed, which the shortfall already counts.
 */
export function contributionToClose(
  shortfall: Extract<Shortfall, { kind: "shortfall" }>,
  projection: Extract<Projection, { kind: "projected" }>,
): number {
  const neededPot = shortfall.perYear / (shortfall.assumptions.withdrawalRate / 100);
  return neededPot / fundingFactor(projection.assumptions.realReturn, projection.months);
}
