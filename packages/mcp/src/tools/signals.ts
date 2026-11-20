/* ---------------------------------------------------------------------------
   `get_signals`: mirrors `GET /signals` (ADR-0012). The overview's findings, computed
   by Khipu and never by a model, each with `based_on` so a claim can be checked. The
   tool relays them; it does not rephrase a signal or add one.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { describeFigure, Money, MoneyFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Signal = z.object({
  id: z.string(),
  domain: z.string(),
  title: z.string(),
  detail: z.string(),
  action: z.string().optional(),
  href: z.string().optional(),
  annual_value: Money.optional(),
  severity: z.string().optional(),
  based_on: z.array(z.string()),
});

export const Signals = z.object({
  base_currency: z.string(),
  total_on_the_table: MoneyFigure,
  worth_money: z.array(Signal),
  worth_attention: z.array(Signal),
});

export const getSignals = defineTool({
  name: "get_signals",
  title: "Get signals",
  description:
    "What Khipu ranks as worth acting on, computed from the owner's balances, spending, holdings and subscriptions and never invented by a model. "
    + "Each signal belongs to an area (`domain`): cash, portfolio, tax, income, commitments, data, property, retirement or equity. The set can grow, so treat an unfamiliar value as a new area rather than an error. "
    + "`worth_money` is ordered by what each is worth a year (`annual_value`), `worth_attention` by severity. "
    + "Each signal carries `based_on`, the figures it rests on, so it can be checked. "
    + "`total_on_the_table` is KNOWN or WITHHELD with a reason; a withheld total is not zero. An empty list means nothing was found, not that nothing was checked. "
    + "Needs the khipu.read Permission (every read), because it folds several resources together.",
  permissions: ["khipu.read"],
  inputSchema: z.object({}),
  outputSchema: Signals,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Signals>>((c) => c.GET("/signals"));
    if (!r.ok) return r.result;
    const s = dropNulls(r.data);
    return success(
      s,
      `${s.worth_money.length} signal(s) worth money, ${s.worth_attention.length} worth attention; ${describeFigure("total on the table", s.total_on_the_table)}.`,
    );
  },
});
