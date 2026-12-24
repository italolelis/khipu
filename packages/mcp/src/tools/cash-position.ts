/* ---------------------------------------------------------------------------
   `get_cash_position`: mirrors `GET /cash-position` (ADR-0012). The runway is months
   of living costs liquid assets cover; it is WITHHELD, with the reason, when no month
   has closed or nothing was spent, and the summary says so instead of printing a zero.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

export const CashPosition = z.object({
  base_currency: z.string(),
  runway: z.object({
    months: NumberFigure,
    target_months: z.number(),
    liquid: MoneyFigure,
    living_costs_monthly: MoneyFigure,
  }),
  idle_cash: z.object({
    total: MoneyFigure,
    forgone_per_year: MoneyFigure,
    threshold_rate: z.number(),
    benchmark_rate: z.number(),
    accounts: z.array(z.object({
      account_id: z.string(), name: z.string(), balance: Money, interest_rate: z.number().optional(),
    })),
  }),
});

export const getCashPosition = defineTool({
  name: "get_cash_position",
  title: "Get cash position",
  description:
    "How many months of living costs the owner's liquid assets cover (the emergency-fund runway) against the target on their profile, "
    + "and the cash earning below the idle-cash rate, with what that costs a year against the benchmark rate. "
    + "The runway is measured over closed months and is WITHHELD, with the reason, when none has closed or nothing was spent; it is not a runway of zero. "
    + "`target_months`, `threshold_rate` and `benchmark_rate` are settings, not measurements. Accounts without a recorded `interest_rate` are excluded; an explicitly recorded 0% counts as a rate. "
    + "Needs the khipu.read Permission, because it folds balances and spending.",
  permissions: ["khipu.read"],
  inputSchema: z.object({}),
  outputSchema: CashPosition,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof CashPosition>>((c) => c.GET("/cash-position"));
    if (!r.ok) return r.result;
    const p = dropNulls(r.data);
    return success(
      p,
      `${describeFigure("Runway (months)", p.runway.months)}; ${describeFigure("liquid", p.runway.liquid)}; ${describeFigure("idle cash", p.idle_cash.total)}.`,
    );
  },
});
