/* ---------------------------------------------------------------------------
   `set_budget`, `clear_budget`: mirror `PUT/DELETE /budgets/{category_id}`
   (ADR-0012). The planning writes. The Goal writes went with Goals (#173).

   ANNOTATIONS, DECIDED.
   set_budget    destructive FALSE (replaces one figure, the old one is in the audit log),
                 idempotent TRUE (the same amount leaves the same budget).
   clear_budget  destructive TRUE (the figure is removed), idempotent TRUE (the API
                 answers 200 for a category with none: the state asked for is the state).
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { formatMoney, Money } from "../figures.js";
import { deletedResult, DeletedResult, describeEffects, writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

type DeletedWire = Parameters<typeof deletedResult>[0];

export const setBudget = defineWriteTool({
  name: "set_budget",
  permissions: ["khipu.budgets.write"],
  title: "Set a category's monthly budget",
  description:
    "Set the monthly budget for one Category, replacing any it has, in the reporting currency. Must be above zero: to take a budget off use clear_budget. "
    + "Same arguments always leave the same state. Needs the khipu.budgets.write Permission.",
  inputSchema: z.object({
    category_id: z.string().min(1),
    monthly: z.number().positive().describe("The monthly limit, in the reporting currency."),
  }),
  resultSchema: z.object({ category_id: z.string(), monthly: Money }),
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<{ category_id: string; monthly: { amount: number; currency: string } }>((c) => c.PUT("/budgets/{category_id}", {
      params: { path: { category_id: args.category_id }, ...writeParams(w) },
      body: { monthly: args.monthly },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { category_id: r.data.category_id, monthly: { amount: r.data.monthly.amount, currency: r.data.monthly.currency } } };
  },
  summarise: (r) => `category ${r.category_id} has a monthly budget of ${formatMoney(r.monthly)}.`,
});

export const clearBudget = defineWriteTool({
  name: "clear_budget",
  permissions: ["khipu.budgets.write"],
  title: "Take a category's budget off",
  description:
    "Remove one Category's monthly budget. A Category with none is left as it is. The preview shows what the removal would take with it. "
    + "Needs the khipu.budgets.write Permission.",
  inputSchema: z.object({ category_id: z.string().min(1) }),
  resultSchema: z.object({ deleted: DeletedResult }),
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<DeletedWire>((c) => c.DELETE("/budgets/{category_id}", {
      params: { path: { category_id: args.category_id }, ...writeParams(w) },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { deleted: deletedResult(r.data) } };
  },
  summarise: (r) => `the budget of category ${r.deleted.id} is removed.${describeEffects(r.deleted)}`,
});
