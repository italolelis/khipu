/* ---------------------------------------------------------------------------
   CASHFLOW, AS A SERVICE (khipu-private#252). The Cashflow page and `GET /cashflow-months`
   call the same Operations, so a month's surplus and savings rate cannot differ
   between the screen and an agent.

   TWO READS, because the picker and the month are different sizes. A period is
   a MONTH and months accrue with time, so `getCashflowMonths` is the index (no
   lines, unless a range is asked for, #197) and `getCashflow` is ONE month in full, chosen by `month` and clamped
   to the most recent when it names none that exists, as the page always did. The
   API refuses an unknown month with 404 instead; it is the handler that compares
   `period.id` with what was asked.

   THREE READINGS, ONE OPERATION (#106, ADR-0038). Cashflow is `month`, `trend` and
   `committed`, each its own route, and `reading` says which one is asking so the
   read builds only what that tab draws, the way `getPortfolioPage` does. A field
   a reading does not draw is empty or undefined, never computed and thrown away:
   the Month tab was paying for the twelve-month outlook, and Committed would
   have paid for a month's rollup and the Category tree.

   NO `month` OPENS ON THE LAST CLOSED MONTH, not the newest (`lib/cashflow-month.ts`
   says why). The month still running stays reachable by naming it, and `pace`
   is the one line the Month tab draws about it.

   RETURNS THE DOMAIN, NOT THE WIRE. The savings rate is withheld on the wire
   when no income landed in the month (`hasIncome`): the domain returns 0, which
   reads as a claim.

   PERMISSION. `khipu.transactions.read`: a month is transactions grouped. The
   page also draws budget variance beside it, and so does the wire
   (`budget_variance`: each budget's limit, what the month spent against it, and
   the difference), from the same `budgetVariance` the page calls.

   SIGNALS AND THE CASH POSITION are the overview's substance, served here as
   `getSignals` and `getCashPosition` so an agent reads what the page ranks and
   quotes (spec story 25/26). They fold several resources (balances, spending,
   holdings, subscriptions), so they need `khipu.read`, as `getAdvice` did.
--------------------------------------------------------------------------- */
import { getFinanceData } from "@/db/queries";
import { allPeriods, monthIndex, periodFor, type MonthRef } from "@/db/rollup";
import { baselineFor } from "@/lib/baseline-read";
import type { YearTotals } from "@/lib/baseline";
import { paceOf, pickMonth, type Pace } from "@/lib/cashflow-month";
import type { DailySpent } from "@/lib/daily-spent";
import { dailySpentFor } from "@/lib/daily-spent-read";
import { today as clockToday } from "@/lib/clock";
import { listCategories } from "@/lib/categories";
import { moneyFlowWindow } from "@/lib/money-flow-read";
import { monthRange } from "@/lib/month-range";
import { monthsAround, type FlowMonth } from "@/lib/overview-charts";
import { unconvertedTransfers, type OwnTransfers } from "@/lib/own-transfers";
import { DEFAULT_CHOICE, type MoneyFlowWindow, type Resolved } from "@/lib/overview-period";
import { DEFAULT_PREFERENCES, type Preferences } from "@/lib/preferences";
import { EXPECTATION_SOURCES, expectations, outlookByMonth } from "@/lib/planning";
import type { ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";
import type { FinanceData, Period } from "@/lib/schema";
import { budgetVariance, cashflowMetrics } from "@/lib/selectors";
import { computeCashPosition, computeSignals, type SignalReport } from "@/lib/signals";
import { defineOperation, type Ctx } from "./operation";

/** The sentence for transfers with no rate, for the wire to say what the shared read says. */
export { unconvertedTransfers, type OwnTransfers };

const MONTH = /^\d{4}-\d{2}$/;

/** Which tab of Cashflow is reading. `month` is what every caller got before the tabs. */
export type CashflowReading = "month" | "trend" | "committed";

export type CashflowTrend = {
  /** The closed months the window covers and its span, or the reason it covers none. */
  resolved: Resolved;
  /** The window's totals; the same `totalsOfMonths` the score's year is summed with. */
  year: YearTotals;
  /** Income and the three buckets, month by month, oldest first. */
  flow: FlowMonth[];
  /** The largest day-to-day Categories over the same months. */
  dayToDay: MoneyFlowWindow["view"]["dayToDay"];
  /** Where the money came from, over the same months. */
  income: MoneyFlowWindow["income"];
  /** The reader's savings target, a percentage of income: what Invested is judged against. */
  investTarget: number;
};

/** What a month says beside its lines: the bucket totals, surplus and savings rate, and each budget against it. */
export type MonthFigures = {
  period: Period;
  metrics: ReturnType<typeof cashflowMetrics>;
  variance: ReturnType<typeof budgetVariance>;
  currency: string;
};

/* ONE DEFINITION, so a month read on its own and the same month in a range cannot differ. */
const figuresOf = (period: Period, data: FinanceData, tree: Awaited<ReturnType<typeof listCategories>>): MonthFigures => ({
  period,
  metrics: cashflowMetrics(period),
  variance: data.budgets.length ? budgetVariance(period, data.budgets, tree) : [],
  currency: data.meta.currency,
});

export type CashflowData = {
  data: FinanceData;
  months: MonthRef[];
  period: Period | undefined;
  /** The month's bucket totals, surplus and savings rate, from the one function the page uses. */
  metrics: ReturnType<typeof cashflowMetrics> | undefined;
  /** Each budget against what the month spent, worst first; empty when no budget is set. */
  variance: ReturnType<typeof budgetVariance>;
  categories: Awaited<ReturnType<typeof listCategories>>;
  committed: ExpectedMonth[];
  committedExcluded: ExcludedCharge[];
  committedSources: string[];
  /** The month still running, as one line. Month reading only, and absent when none is running. */
  pace?: Pace;
  /** The month's Spent day by day (#223), when `daily` asked for it and `month` names it. */
  daily?: DailySpent;
  /**
   * Twelve months with the one being read among them, oldest first: the chart the month is
   * picked from. Month reading only, and not on a lean one.
   */
  around?: FlowMonth[];
  /** The last Closed month (`baseline()`), which the month picker marks the months after. Month reading only. */
  closedThrough?: string;
  /** Trend reading only. */
  trend?: CashflowTrend;
};

/**
 * One reading of Cashflow: a month in full, the closed months in a row, or what recurring charges
 * will take from the months ahead.
 */
export const getCashflow = defineOperation({
  name: "getCashflow",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: {
    month?: string;
    /** Skip the forward outlook, the Category tree and the pace, which only the page draws. */
    lean?: boolean;
    reading?: CashflowReading;
    /** Also the month's Spent day by day, which no page draws, so no page pays for its read. */
    daily?: boolean;
  }): Promise<CashflowData> => {
    const reading = input.reading ?? "month";
    /* Validated, not trusted: `pickMonth` falls back to the last closed month, so
       a hand-edited `?month=` lands somewhere real. */
    const asked = MONTH.test(input.month ?? "") ? input.month : undefined;
    const none = {
      months: [], period: undefined, metrics: undefined, variance: [], categories: [],
      committed: [], committedExcluded: [], committedSources: [],
    } satisfies Omit<CashflowData, "data">;

    if (reading === "trend") {
      /* THE SAME WINDOW THE OVERVIEW OPENS ON (the score's own year, twelve closed months), summed
         by the same function, so Trend and the Overview's tiles cannot disagree about a year. */
      const [data, w] = await Promise.all([getFinanceData(ctx.scope, { periods: 0 }), moneyFlowWindow(ctx.scope, DEFAULT_CHOICE)]);
      /* `meta.preferences` is a loose record on the read model; the target is the one key read. */
      const prefs = (data.meta.preferences ?? {}) as Partial<Preferences>;
      return {
        data, ...none,
        trend: {
          resolved: w.resolved, year: w.view.year, flow: w.view.flow, dayToDay: w.view.dayToDay, income: w.income,
          investTarget: prefs.targetSavingsRate ?? DEFAULT_PREFERENCES.targetSavingsRate,
        },
      };
    }

    if (reading === "committed") {
      const [data, outlook, expected] = await Promise.all([
        getFinanceData(ctx.scope, { periods: 0 }), outlookByMonth(ctx.scope), expectations(ctx.scope),
      ]);
      return {
        data, ...none, committed: outlook, committedExcluded: expected.excluded,
        committedSources: EXPECTATION_SOURCES.map((s) => s.label),
      };
    }

    /* IN PARALLEL: `monthIndex` and `periodFor` are views of one memoised read
       (`rollup.ts` § allPeriods), so awaiting them in sequence would serialise
       round trips on Postgres for one query's worth of work. `periods: 0`
       because the months come from the rollup, not the read model. */
    const [data, months, { baseline: b }] = await Promise.all([
      getFinanceData(ctx.scope, { periods: 0 }), monthIndex(ctx.scope), baselineFor(ctx.scope),
    ]);
    const picked = pickMonth(months.map((m) => m.id), asked, b.closedThrough);
    const period = await periodFor(ctx.scope, picked);

    /* THE MONTH RUNNING, as one line, and only when it exists in the rollup: a month with no
       transaction yet has nothing to pace. */
    const today = clockToday();
    const runningId = today.slice(0, 7);
    const running = months.some((m) => m.id === runningId) ? await periodFor(ctx.scope, runningId) : undefined;
    const pace = input.lean ? undefined : paceOf({
      today,
      open: running ? { id: running.id, label: running.label, soFar: cashflowMetrics(running).discretionary } : undefined,
      typical: b.metrics?.discretionary,
    });

    /* THE TREE IS NEEDED EVEN WHEN `lean` DROPS IT FROM THE REPLY: a parent's budget
       caps its whole area, so variance rolls Subcategories up through it. */
    const tree = await listCategories(ctx.scope);
    const figures = period ? figuresOf(period, data, tree) : undefined;
    /* Only for the month that was asked for: a clamped one is refused by the caller. */
    const daily = input.daily && period && period.id === asked
      ? await dailySpentFor(ctx.scope, { period, baselineIds: b.months, base: data.meta.currency, today })
      : undefined;
    return {
      data, months, period, metrics: figures?.metrics,
      variance: figures?.variance ?? [],
      categories: input.lean ? [] : tree,
      committed: [], committedExcluded: [], committedSources: [],
      ...(pace ? { pace } : {}),
      ...(daily ? { daily } : {}),
      ...(!input.lean && period ? { around: monthsAround(await allPeriods(ctx.scope), period.id, b.closedThrough) } : {}),
      ...(b.closedThrough ? { closedThrough: b.closedThrough } : {}),
    };
  },
});

/**
 * Every month there is, newest first, with how completely each is covered. No lines.
 *
 * WITH A RANGE (`from` and `to`, `YYYY-MM`, inclusive) only the months inside it, each with its
 * figures; half a range, a backwards or a too long one is refused (`InvalidMonthRange`).
 * ONE READ OF EACH INPUT, not one per month: the rollup already holds every month.
 */
export const getCashflowMonths = defineOperation({
  name: "getCashflowMonths",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { from?: string; to?: string } | void): Promise<Array<MonthRef & { figures?: MonthFigures }>> => {
    const range = monthRange(input?.from, input?.to);
    if (!range) return monthIndex(ctx.scope);
    const [data, periods, tree] = await Promise.all([
      getFinanceData(ctx.scope, { periods: 0 }),
      allPeriods(ctx.scope),
      listCategories(ctx.scope),
    ]);
    return periods
      .filter((p) => p.id >= range.from && p.id <= range.to)
      .map((p) => ({
        id: p.id, label: p.label, shortLabel: p.shortLabel,
        coverage: p.coverage, builtFrom: p.builtFrom, coverageNote: p.coverageNote, derived: p.derived,
        figures: figuresOf(p, data, tree),
      }));
  },
});

/** The overview's ranked findings: what is worth money, what needs attention, and the sum on the table. */
export const getSignals = defineOperation({
  name: "getSignals",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<SignalReport> => computeSignals(ctx.scope),
});

export type CashPosition = Awaited<ReturnType<typeof computeCashPosition>>;

/** Months of living costs liquid assets cover, and the cash earning below the idle-cash rate. */
export const getCashPosition = defineOperation({
  name: "getCashPosition",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<CashPosition> => computeCashPosition(ctx.scope),
});
