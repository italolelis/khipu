/* ---------------------------------------------------------------------------
   `get_equity_summary` (khipu-private#272): mirrors `GET /equity-summary`. THREE KINDS OF NUMBER, KEPT
   APART AND NEVER ADDED: a conditional scenario, money that arrived, money owed (gross).
   The summary names each separately and says "withheld" for one that cannot be stated.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { describeFigure, MoneyFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

export const EquitySummary = z.object({
  as_of: z.string(),
  base_currency: z.string(),
  employer_id: z.number().optional(),
  scenario_total: MoneyFigure,
  scenario_if_you_stay: MoneyFigure,
  realised: MoneyFigure,
  realised_payouts: z.number(),
  traced_payouts: z.number(),
  owed: MoneyFigure,
  owed_next_due: z.string().optional(),
  withheld_at_payout: MoneyFigure,
  priced_grants: z.number(),
  withheld_grants: z.number(),
});

export const getEquitySummary = defineTool({
  name: "get_equity_summary",
  title: "Get equity summary",
  description:
    "What employer equity is worth, has paid and is owed, as three kinds of number that must never be added together: `scenario_total` is a conditional "
    + "figure resting on the prices on file; `realised` is money that arrived; `owed` is money agreed and not yet paid, and GROSS because no tax rate exists for it. "
    + "`withheld_at_payout` is gross minus net where a payout states both (observed, never computed). Each is WITHHELD with its reason, not zero, when it cannot be stated. "
    + "Optionally narrow to one employer with `employer_id`. Needs the khipu.equity.read Permission.",
  permissions: ["khipu.equity.read"],
  inputSchema: z.object({ employer_id: z.number().int().positive().optional().describe("Only this employer.") }),
  outputSchema: EquitySummary,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    const r = await api.request<z.infer<typeof EquitySummary>>((c) =>
      c.GET("/equity-summary", { params: { query: args.employer_id === undefined ? {} : { employer_id: args.employer_id } } }));
    if (!r.ok) return r.result;
    const e = r.data;
    const parts = [
      describeFigure("scenario", e.scenario_total), describeFigure("realised", e.realised), describeFigure("owed (gross)", e.owed),
    ];
    return success(e, `${parts.join("; ")}.`);
  },
});
