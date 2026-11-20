/* ---------------------------------------------------------------------------
   `get_performance` (khipu-private#272): mirrors `GET /performance`.

   THE MONEY-WEIGHTED RETURN'S WITHHELD REASON PASSES THROUGH UNCHANGED. Only the solver
   knows which of three things stopped it (too few movements, money flowing one way, no
   rate that fits), and a reworded reason would tell the reader something the solver did
   not say. The summary quotes it rather than printing a number.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const DatedReturn = z.object({ on: z.string(), pct: z.number() });
const RiskFigures = z.object({ volatility_pct: z.number(), max_drawdown_pct: z.number() });

export const Performance = z.object({
  base_currency: z.string(),
  twr: NumberFigure,
  twr_annualised: NumberFigure,
  mwr: NumberFigure,
  max_drawdown: NumberFigure,
  max_drawdown_from: z.string().optional(),
  max_drawdown_to: z.string().optional(),
  volatility: NumberFigure,
  best_day: DatedReturn.optional(),
  worst_day: DatedReturn.optional(),
  current_value: MoneyFigure,
  total_invested: MoneyFigure,
  absolute_gain: MoneyFigure,
  dividends_received: MoneyFigure,
  warnings: z.array(z.string()),
  benchmark: z.object({ symbol: z.string(), label: z.string(), total_return_pct: NumberFigure }).optional(),
  risk: z.object({
    days: z.number(), from: z.string(), to: z.string(), label: z.string(), portfolio: RiskFigures, benchmark: RiskFigures,
  }).optional(),
  by_month: z.array(z.object({
    year: z.number(), total_pct: z.number(), incomplete: z.boolean(), cumulative_pct: z.number(),
    months: z.array(z.object({ month: z.number(), pct: z.number(), unpriced: z.number().optional(), held: z.number().optional() })),
  })),
});

export const getPerformance = defineTool({
  name: "get_performance",
  title: "Get performance",
  description:
    "The portfolio's returns: time-weighted return (TWR, and annualised), money-weighted return (MWR, which counts when money was paid in), "
    + "maximum drawdown (measured on the return index, not on value) and volatility, reconstructed from trade history and stored prices. "
    + "A return needs trade history: with none, every figure is WITHHELD with a reason. The MWR is withheld with the reason its solver states "
    + "(too few movements, money only flowing one way, or no rate that fits), passed on unchanged. Current value and absolute gain are withheld "
    + "on any day a held position had no price. `warnings` names what the reconstruction cannot see. Needs the khipu.portfolio.read Permission.",
  permissions: ["khipu.portfolio.read"],
  inputSchema: z.object({}),
  outputSchema: Performance,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Performance>>((c) => c.GET("/performance"));
    if (!r.ok) return r.result;
    const p = r.data;
    const parts = [
      describeFigure("TWR", p.twr), describeFigure("MWR", p.mwr), describeFigure("max drawdown", p.max_drawdown),
    ];
    if (p.warnings.length) parts.push(`${p.warnings.length} warning(s)`);
    return success(p, `${parts.join("; ")}.`);
  },
});
