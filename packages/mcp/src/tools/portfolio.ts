/* ---------------------------------------------------------------------------
   `get_portfolio` (khipu-private#272): `GET /holdings` and `GET /allocation` in one answer, because
   an agent asked "what do I hold and how is it spread" would otherwise make both calls.

   COST BASIS AND MARKET VALUE STAY TWO FIELDS, as on the wire (AGENTS.md: `value` is cost
   basis, `marketValue` is market value, never conflated). A position nobody priced keeps
   its cost basis and has a WITHHELD market value with the API's reason, and the portfolio
   total waits for every position to be priced. The summary is built from the same
   KNOWN/WITHHELD branch so a client showing only the text cannot read a part-priced
   total as a market value.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Holding = z.object({
  id: z.number(),
  name: z.string(),
  isin: z.string().optional(),
  account_id: z.string().optional(),
  security_id: z.string(),
  symbol: z.string().optional(),
  shares: z.number().optional(),
  asset_class: z.string(),
  geography: z.string(),
  cost_basis: MoneyFigure,
  market_value: MoneyFigure,
  market_value_as_of: z.string().optional(),
  market_value_source: z.string().optional(),
  gain: MoneyFigure,
  gain_pct: NumberFigure,
  weight_pct: z.number(),
});

const Slice = z.object({ label: z.string(), effective_value: Money, weight_pct: z.number(), positions: z.number() });

export const Portfolio = z.object({
  holdings: z.object({
    base_currency: z.string(),
    items: z.array(Holding),
    totals: z.object({
      positions: z.number(),
      cost_basis: MoneyFigure,
      market_value: MoneyFigure,
      gain: MoneyFigure,
      gain_pct: NumberFigure,
      priced_coverage_pct: z.number(),
    }),
  }),
  allocation: z.object({
    base_currency: z.string(),
    effective_total: MoneyFigure,
    priced_coverage_pct: z.number(),
    by_asset_class: z.array(Slice),
    by_geography: z.array(Slice),
    by_broker: z.array(Slice),
    top_1_pct: NumberFigure,
    top_3_pct: NumberFigure,
    top_5_pct: NumberFigure,
    herfindahl: NumberFigure,
    overlaps: z.array(z.object({
      theme: z.string(), names: z.array(z.string()), effective_value: Money, weight_pct: z.number(), note: z.string(),
    })),
    duplicates: z.array(z.object({
      isin: z.string(), name: z.string(), accounts: z.array(z.string()), effective_value: Money, weight_pct: z.number(),
    })),
  }),
});

type Holdings = z.infer<typeof Portfolio>["holdings"];
type Allocation = z.infer<typeof Portfolio>["allocation"];

export const getPortfolio = defineTool({
  name: "get_portfolio",
  title: "Get portfolio",
  description:
    "The owner's positions and how they are spread, in the reporting currency. Each holding has its cost basis (what was paid) "
    + "and its market value (what it is worth) as SEPARATE figures; they are never mixed. A position nobody has priced keeps its cost basis "
    + "and its market value is WITHHELD with the reason, and the total market value, gain and gain % are withheld until EVERY position is priced "
    + "(a part-priced total against a full cost base would be a wrong gain). Allocation by asset class and geography is inferred from instrument "
    + "names; read `priced_coverage_pct` before treating a weight as a market weight. Needs the khipu.portfolio.read Permission.",
  permissions: ["khipu.portfolio.read"],
  inputSchema: z.object({}),
  outputSchema: Portfolio,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const h = await api.request<Holdings>((c) => c.GET("/holdings"));
    if (!h.ok) return h.result;
    const a = await api.request<Allocation>((c) => c.GET("/allocation"));
    if (!a.ok) return a.result;
    const t = h.data.totals;
    const parts = [
      `${t.positions} position(s)`,
      describeFigure("cost basis", t.cost_basis),
      describeFigure("market value", t.market_value),
      describeFigure("gain", t.gain),
      `${t.priced_coverage_pct}% priced`,
    ];
    return success({ holdings: h.data, allocation: a.data }, `${parts.join("; ")}.`);
  },
});
