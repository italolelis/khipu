/* ---------------------------------------------------------------------------
   `get_net_worth`: mirrors `GET /net-worth` (ADR-0012), the tracer every later tool
   copies. One API call, the wire shape as the outputSchema, a one-line summary.

   WHAT THE SUMMARY REFUSES TO DO: print a number for a withheld figure. A client that
   shows only the text must not read "net worth 0" where Khipu said "nothing is
   recorded yet", so the summary is built from the same KNOWN/WITHHELD branch.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, formatMoney, Money, MoneyFigure, NumberFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Item = z.object({ name: z.string(), balance: Money });

export const NetWorth = z.object({
  base_currency: z.string(),
  net: MoneyFigure,
  assets: MoneyFigure,
  liabilities: MoneyFigure,
  liquid: MoneyFigure,
  investments_cost_basis: MoneyFigure,
  investments_value: MoneyFigure,
  investments_basis: z.enum(["MARKET", "MIXED"]),
  investments_market_value: MoneyFigure,
  property: MoneyFigure,
  pensions: MoneyFigure,
  leverage_ratio: NumberFigure,
  excluded: z.array(Item),
  derived: z.array(Item),
  unvalued: z.array(z.object({ name: z.string(), reason: z.string() })),
});

export const getNetWorth = defineTool({
  name: "get_net_worth",
  title: "Get net worth",
  description:
    "What the owner owns less what they owe, in the reporting currency, as Khipu's Net worth page shows it. "
    + "Every figure is KNOWN (with its provenance) or WITHHELD (with the reason it cannot be stated); a withheld figure is not zero. "
    + "Investments are reported twice, at cost basis and at market value, and the net total counts `investments_value` (market value per priced position, cost for the rest; `investments_basis` says MARKET or MIXED). "
    + "Accounts whose currency has no stored exchange rate are listed in `excluded` and are in no total. "
    + "Accounts with no known balance are listed in `unvalued`, with why, and are in no total either: the totals are of what is known, and an unvalued account is not an empty one. "
    + "Needs the khipu.accounts.read Permission.",
  permissions: ["khipu.accounts.read"],
  inputSchema: z.object({}),
  outputSchema: NetWorth,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof NetWorth>>((c) => c.GET("/net-worth"));
    if (!r.ok) return r.result;
    const w = r.data;
    const parts = [describeFigure("Net worth", w.net)];
    if (w.net.status === "KNOWN" && w.assets.status === "KNOWN") parts.push(`assets ${formatMoney(w.assets.value)}`);
    if (w.excluded.length) parts.push(`${w.excluded.length} account(s) excluded for want of an exchange rate`);
    if (w.unvalued.length) parts.push(`${w.unvalued.length} account(s) not valued, no balance is known for them`);
    return success(w, `${parts.join("; ")}.`);
  },
});
