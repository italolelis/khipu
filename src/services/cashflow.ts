/* ---------------------------------------------------------------------------
   CASHFLOW, AS A SERVICE (khipu-private#252). The Cashflow page and `GET /cashflow-months`
   call the same Operations, so a month's surplus and savings rate cannot differ
   between the screen and an agent.

   TWO READS, because the picker and the month are different sizes. A period is
   a MONTH and months accrue with time, so `getCashflowMonths` is the index (no
   lines) and `getCashflow` is ONE month in full, chosen by `month` and clamped
   to the most recent when it names none that exists, as the page always did. The
   API refuses an unknown month with 404 instead; it is the handler that compares
   `period.id` with what was asked.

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
   holdings, subscriptions), so they need `khipu.read`, as `getAdvice` does.
--------------------------------------------------------------------------- */
import { getFinanceData } from "@/db/queries";
import { monthIndex, periodFor, type MonthRef } from "@/db/rollup";
import { listCategories } from "@/lib/categories";
import { ownNameSpending } from "@/lib/own-name-spending";
import type { OwnNameSpend } from "@/lib/own-transfers";
import { EXPECTATION_SOURCES, expectations, outlookByMonth } from "@/lib/planning";
import type { ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";
import type { FinanceData, Period } from "@/lib/schema";
import { budgetVariance, cashflowMetrics } from "@/lib/selectors";
import { computeCashPosition, computeSignals, type SignalReport } from "@/lib/signals";
import { defineOperation, type Ctx } from "./operation";

const MONTH = /^\d{4}-\d{2}$/;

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
  /** Variable Categories holding payments to the owner's own name this month; the page names them. */
  ownNameSpending: OwnNameSpend[];
};

/** One month in full, the index of every month, and what recurring charges will take from the ones ahead. */
export const getCashflow = defineOperation({
  name: "getCashflow",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { month?: string; /** Skip the forward outlook and the Category tree, which only the page draws. */ lean?: boolean }): Promise<CashflowData> => {
    /* Validated, not trusted: `periodFor` falls back to the most recent month, so
       a hand-edited `?month=` lands somewhere real. */
    const month = MONTH.test(input.month ?? "") ? input.month : undefined;
    /* IN PARALLEL: `monthIndex` and `periodFor` are views of one memoised read
       (`rollup.ts` § allPeriods), so awaiting them in sequence would serialise
       round trips on Postgres for one query's worth of work. `periods: 0`
       because the months come from the rollup, not the read model. */
    const [data, months, period] = await Promise.all([
      getFinanceData(ctx.scope, { periods: 0 }),
      monthIndex(ctx.scope),
      periodFor(ctx.scope, month),
    ]);
    /* THE TREE IS NEEDED EVEN WHEN `lean` DROPS IT FROM THE REPLY: a parent's budget
       caps its whole area, so variance rolls Subcategories up through it. */
    const tree = await listCategories(ctx.scope);
    return {
      data, months, period, metrics: period ? cashflowMetrics(period) : undefined,
      variance: period && data.budgets.length ? budgetVariance(period, data.budgets, tree) : [],
      categories: input.lean ? [] : tree,
      committed: input.lean ? [] : await outlookByMonth(ctx.scope),
      committedExcluded: input.lean ? [] : (await expectations(ctx.scope)).excluded,
      committedSources: EXPECTATION_SOURCES.map((s) => s.label),
      /* ONLY THE PAGE DRAWS THE NOTICE, so the wire (`lean`) does not pay for the read. */
      ownNameSpending: input.lean || !period
        ? []
        : await ownNameSpending(ctx.scope, period.id, new Map(tree.map((c) => [c.id, c.name]))),
    };
  },
});

/** Every month there is, newest first, with how completely each is covered. No lines. */
export const getCashflowMonths = defineOperation({
  name: "getCashflowMonths",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<MonthRef[]> => monthIndex(ctx.scope),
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
