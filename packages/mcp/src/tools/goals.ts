/* ---------------------------------------------------------------------------
   `list_goals`: mirrors `GET /goals` (ADR-0012). A goal with no funding account has no
   progress, which is not a progress of zero: its figures are WITHHELD with the reason.
   `months_to_target` is null on the wire whenever `required_per_month` is withheld; it
   is omitted here, and the withheld figure carries the explanation.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { describeFigure, Money, MoneyFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Goal = z.object({
  id: z.string(),
  name: z.string(),
  target: Money,
  target_date: z.string().optional(),
  progress: MoneyFigure,
  remaining: MoneyFigure,
  required_per_month: MoneyFigure,
  months_to_target: z.number().optional(),
  funded_by: z.array(z.object({ id: z.string(), name: z.string() })),
  unconverted: z.array(z.object({ name: z.string(), balance: Money })),
  met: z.boolean(),
  overdue: z.boolean(),
});

export const Goals = z.object({
  base_currency: z.string(),
  total_target: MoneyFigure,
  total_progress: MoneyFigure,
  items: z.array(Goal),
  excluded: z.array(z.object({ id: z.string(), name: z.string(), reason: z.string(), partial: z.boolean() })),
  fundable_accounts: z.array(z.object({
    id: z.string(), name: z.string(), currency: z.string(), taken_by: z.string().optional(),
  })),
});

export const listGoals = defineTool({
  name: "list_goals",
  title: "List goals",
  description:
    "Every savings goal with its progress, what is still to go, and what must go in each month to land on the target date. "
    + "Each of `progress`, `remaining` and `required_per_month` is KNOWN or WITHHELD with the reason: a goal with no funding account has no progress rather than a progress of zero, "
    + "and a funding account with no exchange rate is named in `unconverted` and left out of progress. A funding account with no known balance is left out too, and progress is withheld when none is left. `excluded` names the goals the totals miss, in whole or in part. "
    + "`months_to_target` and `target_date` are omitted when not recorded. Reading progress reveals the balances of the funding accounts. "
    + "Needs the khipu.goals.read Permission.",
  permissions: ["khipu.goals.read"],
  inputSchema: z.object({}),
  outputSchema: Goals,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Goals>>((c) => c.GET("/goals"));
    if (!r.ok) return r.result;
    const g = dropNulls(r.data);
    return success(g, `${g.items.length} goal(s); ${describeFigure("total progress", g.total_progress)}; ${describeFigure("total target", g.total_target)}.`);
  },
});
