/* ---------------------------------------------------------------------------
   `get_budgets`: mirrors `GET /budgets` (ADR-0012). With no income stated or observed
   the plan cannot be measured, so `unallocated` and `projected_surplus` arrive WITHHELD
   with that reason; the summary repeats it rather than printing a negative number.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Budget = z.object({
  category_id: z.string(), name: z.string(), monthly: Money, sub_limit_of: z.string().optional(),
});

export const Budgets = z.object({
  base_currency: z.string(),
  expected_income: MoneyFigure,
  income_source: z.string(),
  total_budgeted: MoneyFigure,
  budgeted_count: z.number(),
  sub_limit_count: z.number(),
  unallocated: MoneyFigure,
  projected_surplus: MoneyFigure,
  projected_savings_rate: NumberFigure,
  target_savings_rate: z.number(),
  items: z.array(Budget),
  unbudgeted: z.array(z.object({ category_id: z.string(), name: z.string(), typical: Money })),
  contradictions: z.array(z.object({
    parent_id: z.string(), parent_name: z.string(), parent_budget: Money, children_total: Money, over: Money,
    children: z.array(Budget), reading: z.string(),
  })),
  under_pressure: z.array(z.object({
    category_id: z.string(), name: z.string(), budget: Money, committed: Money, over: Money, share: z.number(),
    items: z.array(z.object({ label: z.string(), monthly: Money })),
  })),
});

export const getBudgets = defineTool({
  name: "get_budgets",
  title: "Get budgets",
  description:
    "Every monthly budget, what a month brings in, and whether the plan fits inside it, as the Budget page shows it. "
    + "`unallocated` is income minus budgeted and nothing else; `projected_surplus` also folds in an estimate of the unbudgeted categories. "
    + "With no income stated on the profile or observed in the data, both are WITHHELD with the reason, because a plan cannot be measured against nothing; a withheld figure is not zero. "
    + "`income_source` says whether income was PROFILE, OBSERVED or NONE. A `contradictions` entry is a parent whose sub-limits exceed it: neither figure is changed and one is wrong. "
    + "`under_pressure` lists budgets that committed charges (subscriptions, property) already fill or exceed. A sub-limit has `sub_limit_of`; one that is not recorded is omitted. "
    + "Needs the khipu.budgets.read and khipu.transactions.read Permissions: income and typical spend are derived from transactions.",
  permissions: ["khipu.budgets.read", "khipu.transactions.read"],
  inputSchema: z.object({}),
  outputSchema: Budgets,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Budgets>>((c) => c.GET("/budgets"));
    if (!r.ok) return r.result;
    const b = dropNulls(r.data);
    const parts = [`${b.budgeted_count} budget(s)`, describeFigure("total budgeted", b.total_budgeted), describeFigure("unallocated", b.unallocated)];
    if (b.contradictions.length) parts.push(`${b.contradictions.length} contradiction(s) between parents and their sub-limits`);
    if (b.under_pressure.length) parts.push(`${b.under_pressure.length} budget(s) under pressure from committed charges`);
    return success(b, `${parts.join("; ")}.`);
  },
});
