/* ---------------------------------------------------------------------------
   `get_cashflow`: mirrors `GET /cashflow-months/{month}` and, for "the recent N",
   `GET /cashflow-months` followed by one read per month (ADR-0012). The month is
   asked for by name and a month that does not exist is the API's 404, which arrives as
   an error result: an agent that asked for March must not be handed April.

   The list is newest first, so "recent N" is its first N ids. Months are read one at a
   time and stop at the first refusal, so a half-readable answer is never presented as
   a whole one.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { failure } from "../errors.js";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const BudgetVariance = z.object({
  category_id: z.string(), name: z.string(), limit: Money, actual: Money, difference: Money, over: z.boolean(),
});

export const CashflowMonth = z.object({
  id: z.string(),
  label: z.string(),
  coverage: z.string(),
  coverage_note: z.string().optional(),
  derived: z.boolean(),
  base_currency: z.string(),
  net_income: MoneyFigure,
  spending: z.object({
    fixed: MoneyFigure, invest: MoneyFigure, variable: MoneyFigure, total: MoneyFigure, surplus: MoneyFigure,
    /* Optional: a Khipu older than this server does not send it. */
    spent: MoneyFigure.optional(),
  }),
  savings_rate: NumberFigure,
  net_sales: Money,
  own_transfers: z.object({
    in: Money, out: Money,
    /* Optional: a Khipu older than this server does not send them. */
    unconverted: z.number().int().optional(), unconverted_reason: z.string().optional(),
  }),
  income_sources: z.array(z.object({ source: z.string(), amount: Money })),
  lines: z.array(z.object({
    category_id: z.string().optional(), category: z.string(), bucket: z.string(), amount: Money, reconstructed: z.boolean(),
  })),
  budget_variance: z.array(BudgetVariance),
  /* Optional: a Khipu older than this server does not send it, and a range never does. */
  daily_spent: z.object({
    status: z.string(), reason: z.string().optional(),
    days: z.array(z.object({ date: z.string(), spent: Money })),
    typical_month: z.object({
      status: z.string(), reason: z.string().optional(),
      days: z.array(z.object({ day: z.number().int(), spent: Money })),
    }),
  }).optional(),
});

const Output = z.object({ months: z.array(CashflowMonth) });

const MAX_RECENT = 24;
const DEFAULT_RECENT = 3;

export const getCashflow = defineTool({
  name: "get_cashflow",
  title: "Get cashflow",
  description:
    "What came in, what went out by bucket (fixed, invest, variable) and by category, and what was left, for one month "
    + "(`month`, as YYYY-MM) or for the most recent months (`recent`, default 3, newest first). Give one of the two, not both. "
    + "`spending.spent` is fixed plus variable; `spending.total` also includes invest. "
    + "`daily_spent` is `spending.spent` added up day by day (to today for the running month), with `typical_month` the same curve for a typical month on every day of this one. "
    + "A month that has no cashflow is an error, never the nearest month. "
    + "`savings_rate` is WITHHELD, with the reason, when no income landed that month: dividing by nothing is not a rate of zero. "
    + "`spending.invest` is the month's share trades' buys minus sells (a month that sold more than it bought carries the shortfall forward); `net_sales` is what it sold over what it bought, which is neither income nor saving. "
    + "`own_transfers` is what moved to or from accounts Khipu does not hold (in and out, gross): in neither income nor spending, so a savings rate cannot see it, and `savings_rate` is WITHHELD when it is more than half of the month's income; `unconverted` counts transfers with no exchange rate, which are in neither amount. "
    + "`coverage` PARTIAL means the month is in progress or its statements do not all reach it, and `coverage_note` says what is missing. "
    + "`budget_variance` sets each budget's limit beside what the month spent. A figure that is not recorded is omitted, not null. "
    + "Needs the khipu.transactions.read Permission.",
  permissions: ["khipu.transactions.read"],
  inputSchema: z.object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month is YYYY-MM, for example 2026-03").optional(),
    recent: z.number().int().min(1).max(MAX_RECENT).optional(),
  }),
  outputSchema: Output,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run({ month, recent }, api) {
    if (month && recent !== undefined) return failure("Give `month` or `recent`, not both.");

    let ids: string[];
    if (month) ids = [month];
    else {
      const list = await api.request<{ items: Array<{ id: string }> }>((c) => c.GET("/cashflow-months"));
      if (!list.ok) return list.result;
      ids = list.data.items.slice(0, recent ?? DEFAULT_RECENT).map((m) => m.id);
    }

    const months: Array<z.infer<typeof CashflowMonth>> = [];
    for (const id of ids) {
      const r = await api.request<z.infer<typeof CashflowMonth>>((c) =>
        c.GET("/cashflow-months/{month}", { params: { path: { month: id } } }));
      if (!r.ok) return r.result;
      months.push(dropNulls(r.data));
    }

    if (!months.length) return success({ months }, "No month has a cashflow recorded yet.");
    const summary = months.map((m) =>
      `${m.id}: ${describeFigure("net income", m.net_income)}; ${describeFigure("spending", m.spending.total)}; ${describeFigure("savings rate", m.savings_rate)}`,
    ).join(" | ");
    return success({ months }, `${summary}.`);
  },
});
