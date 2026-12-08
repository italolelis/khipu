/* ---------------------------------------------------------------------------
   `get_dividends` (khipu-private#272): mirrors `GET /dividends`. The forward figures are PROJECTIONS
   (provenance DERIVED), never receipts, and the description says so. With nothing
   received every total is WITHHELD, so the summary cannot read "0 received".
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

export const Dividends = z.object({
  base_currency: z.string(),
  total_received: MoneyFigure,
  trailing_12_months: MoneyFigure,
  projected_12_months: MoneyFigure,
  yield_on_value_pct: NumberFigure,
  payers: z.array(z.object({
    name: z.string(),
    total: Money,
    payment_count: z.number(),
    recent_average: Money,
    cadence: z.string(),
    median_gap_days: z.number(),
    last_paid: z.string().optional(),
    open: z.boolean(),
    next_expected: z.string().optional(),
    confidence: z.string(),
    outlier_count: z.number(),
  })),
  months: z.array(z.object({ month: z.string(), amount: Money, payment_count: z.number() })),
  calendar: z.array(z.object({
    month: z.string(),
    expected: Money,
    items: z.array(z.object({ payer: z.string(), amount: Money, confidence: z.string() })),
  })),
});

export const getDividends = defineTool({
  name: "get_dividends",
  title: "Get dividends",
  description:
    "What the portfolio pays: total received, the trailing twelve months, each payer's cadence and the forward calendar. "
    + "The forward twelve months are PROJECTIONS (provenance DERIVED) from established payment rhythms only: they exclude closed positions and "
    + "use the median payment, so they are not money received. With no dividend recorded every total is WITHHELD with a reason, not zero; "
    + "the yield is withheld until there is a value to divide by. Needs the khipu.portfolio.read Permission.",
  permissions: ["khipu.portfolio.read"],
  inputSchema: z.object({}),
  outputSchema: Dividends,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Dividends>>((c) => c.GET("/dividends"));
    if (!r.ok) return r.result;
    const d = r.data;
    const parts = [
      describeFigure("received", d.total_received), describeFigure("trailing 12 months", d.trailing_12_months),
      describeFigure("projected 12 months", d.projected_12_months), `${d.payers.length} payer(s)`,
    ];
    return success(d, `${parts.join("; ")}.`);
  },
});
