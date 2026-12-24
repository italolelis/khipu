/* ---------------------------------------------------------------------------
   The overview's two readings of money moving — pure, so every line is a test case.

   The cockpit's other judgements moved into the health score
   (`lib/health-score.ts`); what is left here is the pace of a month still
   running, which the score deliberately leaves out, and the money flow the
   tiles under the score print (`moneyFlow`, below).
--------------------------------------------------------------------------- */
import { FIXED_FULL_AT, VARIABLE_FULL_AT } from "@/lib/health-score";
import type { YearTotals } from "@/lib/baseline";
import { ownTransfersNote, type OwnTransfers } from "@/lib/own-transfers";
import { INVESTED_MORE_THAN_INCOME, investedAboveIncome, leftOver } from "@/lib/selectors";

/**
 * The day of the month from which a pace is projected.
 *
 * Eight: before it the sample is one weekend, and a projection from three days
 * of spending is a number that changes more than the thing it measures.
 */
export const PACE_FROM_DAY = 8;
/** Within this fraction of typical, the month is "on" pace rather than over or under. */
const PACE_TOLERANCE = 0.1;

/**
 * This month's discretionary spending, against a typical month's.
 *
 * DISCRETIONARY ONLY. Fixed costs — rent, insurance, subscriptions — land at
 * the start, so a whole-spend pace on the 3rd reads as several times over and
 * on the 28th as nothing left to come. The variable bucket is the part that
 * moves day to day and the part a reader can do something about.
 */
export function monthPace({ spentVariable, day, days, typicalVariable }: {
  spentVariable: number; day: number; days: number; typicalVariable: number;
}): { projected?: number; verdict?: "under" | "on" | "over" } {
  if (day < PACE_FROM_DAY || days <= 0 || typicalVariable <= 0) return {};
  const projected = Math.round((spentVariable / day) * days);
  const ratio = projected / typicalVariable;
  return {
    projected,
    verdict: ratio > 1 + PACE_TOLERANCE ? "over" : ratio < 1 - PACE_TOLERANCE ? "under" : "on",
  };
}

/* ---------------------------------------------------------------------------
   WHERE A MONTH'S INCOME GOES, AS ONE EQUATION: in, less spent, less invested,
   is what is left. The four tiles under the score print exactly these terms, so
   a reader can check the page by subtracting.

   OVER THE SAME CLOSED MONTHS THE SCORE'S MONTHLY FLOW READS (`YearTotals`), and
   against the same lines (`FIXED_FULL_AT`, `VARIABLE_FULL_AT`, the reader's own
   investing target), so a tile and the points it explains cannot disagree. A
   month here is the year's average, not the typical month the gauges use: a bonus
   that was saved is real saving, and the median that steadies a gauge would
   discard it (`lib/baseline.ts` § year).

   LEFT OVER IS WHAT NO BUCKET TOOK: income not spent and not invested. It may be
   negative, and says so — more out than in is a fact, and a floor at zero would
   hide it. It is NOT claimed to be cash: an equity payout counted as income can
   stay as shares, so "kept as cash" is a sentence this function cannot back.
   Uncategorised spending is in the day-to-day bucket already (the rollup files it
   there), so it cannot leak into this figure as saving.

   EACH LINE MISSED IS ALSO A SUM OF MONEY: `over` for a part past its line and
   `short` for investing under its target, a month, in the reporting currency.
   A share says how far off; an amount says what closing it takes, which is the
   thing a reader can act on — and it is arithmetic, so it is done here and not
   left to whoever prints the tile. Zero when the line is kept.

   WITHHELD AS A WHOLE when there is no closed month or no income in them: every
   term but the first is a share of income, and a share of nothing is not zero.
--------------------------------------------------------------------------- */

export type FlowTerm = {
  /** A month, in the reporting currency. */
  amount: number;
  /** Percent of income. */
  share: number;
};

/** A part of spending against the score's line for it. `over`: a month past the line; zero within it. */
type Judged = FlowTerm & { limit: number; within: boolean; over: number };

export type MoneyFlow =
  | {
      kind: "known";
      /** How many closed months the averages are over. */
      months: number;
      /** Income, a month. */
      income: number;
      fixed: Judged;
      dayToDay: Judged;
      /** Fixed plus day-to-day. */
      spent: FlowTerm;
      /** `short`: how much more a month would meet the target; zero when it is met. */
      invested: FlowTerm & { target: number; met: boolean; short: number; withheld?: string };
      /** Income not spent and not invested. Negative when more went out than came in. */
      left: FlowTerm;
      /** Share trades' sales over their purchases across the window, when there were any. Not counted anywhere above. */
      netSales?: number;
      /** Money moved to or from accounts Khipu does not hold across the window. In none of the terms above. */
      ownTransfers?: OwnTransfers;
      /** Months of the window left out of the terms above for that gap. */
      ownGapMonths?: number;
      /**
       * Months of the window no spending source reaches, left out of the terms above:
       * `of` is every month the window covers, so "6 of 12 months have bank data" is
       * `of - months` of `of`. Absent when every month was reached.
       */
      uncovered?: { months: number; of: number };
    }
  | { kind: "withheld"; reason: string };

/** "6 of 12 months have bank data": what an average over a window with a gap in its data says it is over. */
export const bankDataNote = (u: { months: number; of: number }) => `${u.of - u.months} of ${u.of} months have bank data`;

/** `-0` reads as a sign to anything that inspects it, and means nothing. */
const unsigned = (n: number) => (n === 0 ? 0 : n);

export function moneyFlow(year: YearTotals | undefined, investTarget: number): MoneyFlow {
  if (year && year.months <= 0 && year.ownGapMonths && !year.uncoveredMonths) {
    return {
      kind: "withheld",
      reason: `every closed month in this window moved most of its income to or from accounts Khipu does not hold`
        + (year.ownTransfers ? ` (${ownTransfersNote(year.ownTransfers)})` : "")
        + ", so none can be split into spent, invested and left over",
    };
  }
  if (year && year.months <= 0 && year.uncoveredMonths && year.ownGapMonths) {
    return {
      kind: "withheld",
      reason: `no bank has data for ${year.uncoveredMonths} of the closed months in this window, and the rest moved most of `
        + "their income to or from accounts Khipu does not hold, so none can be split into spent, invested and left over",
    };
  }
  if (year && year.months <= 0 && year.uncoveredMonths) {
    /* THE DATA, NOT THE FINANCES: months with a broker's dividends and no bank behind
       them are not months of nothing spent, so there is no figure to average. */
    return {
      kind: "withheld",
      reason: `no bank has data for ${year.uncoveredMonths === 1 ? "the closed month" : "any of the closed months"} in this window — `
        + "a gap in the data, not in the finances — so there is nothing to split into spent, invested and left over",
    };
  }
  if (!year || year.months <= 0) {
    return { kind: "withheld", reason: "no month has closed yet, so there is no month to measure" };
  }
  if (!(year.income > 0)) {
    return {
      kind: "withheld",
      /* "THESE", NOT "THE LAST": a custom window can be any months, and one
         from before an account's records began is exactly the case that says it. */
      reason: `no income is recorded in these ${year.months} closed ${year.months === 1 ? "month" : "months"}, `
        + "so there is nothing to split into spent, invested and left over",
    };
  }
  const month = (n: number) => n / year.months;
  const term = (n: number): FlowTerm => ({ amount: unsigned(month(n)), share: unsigned((n / year.income) * 100) });
  const fixed = term(year.fixed);
  const dayToDay = term(year.variable);
  const invested = term(year.invest);
  /* The line as money: the share of a month's income it allows. */
  const line = (percent: number) => month(year.income) * (percent / 100);
  /* LEFT OVER IS `leftOver`'S, not a subtraction of this file's own: the Overview's
     lead figure and the Cashflow Sankey read the same function. Months and income
     are both positive here, so it is known and has a share. */
  const lo = leftOver({ months: year.months, moneyIn: year.income, spent: year.fixed + year.variable, invested: year.invest });
  const left: FlowTerm = lo.kind === "known" ? { amount: lo.perMonth, share: lo.share ?? 0 } : { amount: 0, share: 0 };
  const judged = (t: FlowTerm, limit: number): Judged => ({
    ...t, limit, within: t.share <= limit, over: unsigned(Math.max(0, t.amount - line(limit))),
  });
  return {
    kind: "known",
    months: year.months,
    income: month(year.income),
    fixed: judged(fixed, FIXED_FULL_AT * 100),
    dayToDay: judged(dayToDay, VARIABLE_FULL_AT * 100),
    spent: term(year.fixed + year.variable),
    invested: {
      ...invested, target: investTarget, met: invested.share >= investTarget,
      short: unsigned(Math.max(0, line(investTarget) - invested.amount)),
      /* A SHARE ABOVE 100% IS NO SHARE (ADR-0028): the amount stands, the percentage does not. */
      ...(investedAboveIncome(year.invest, year.income) ? { withheld: INVESTED_MORE_THAN_INCOME } : {}),
    },
    left,
    ...(year.netSales ? { netSales: year.netSales } : {}),
    ...(year.ownTransfers ? { ownTransfers: year.ownTransfers } : {}),
    ...(year.ownGapMonths ? { ownGapMonths: year.ownGapMonths } : {}),
    ...(year.uncoveredMonths ? { uncovered: { months: year.uncoveredMonths, of: year.ids.length } } : {}),
  };
}

/**
 * The flow IN WHOLE UNITS, as the tiles print it, with left over taken as what
 * the other three leave — so the page subtracts exactly, in money and in shares.
 *
 * Rounded one by one, three shares of a third each print as 33% + 33% + 33%, and
 * the money can miss by a unit the same way: a page that invites a reader to
 * check it by subtracting then fails the check. Left over is the remainder of
 * the equation in the first place, so it absorbs the rounding — by under one
 * unit — and the other three, the ones judged against a line, stay at their own
 * nearest value.
 */
export function asPrinted(f: Extract<MoneyFlow, { kind: "known" }>) {
  const income = unsigned(Math.round(f.income));
  const spent = unsigned(Math.round(f.spent.amount));
  const invested = unsigned(Math.round(f.invested.amount));
  const spentShare = unsigned(Math.round(f.spent.share));
  const investedShare = unsigned(Math.round(f.invested.share));
  return {
    income, spent, invested, left: unsigned(income - spent - invested),
    spentShare, investedShare, leftShare: unsigned(100 - spentShare - investedShare),
  };
}
