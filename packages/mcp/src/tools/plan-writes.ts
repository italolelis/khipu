/* ---------------------------------------------------------------------------
   `set_budget`, `clear_budget`, `create_goal`, `update_goal`, `delete_goal`: mirror
   `PUT/DELETE /budgets/{category_id}` and `POST /goals`, `PATCH/DELETE /goals/{id}`
   (ADR-0012). The planning writes.

   ANNOTATIONS, DECIDED.
   set_budget    destructive FALSE (replaces one figure, the old one is in the audit log),
                 idempotent TRUE (the same amount leaves the same budget).
   clear_budget  destructive TRUE (the figure is removed), idempotent TRUE (the API
                 answers 200 for a category with none: the state asked for is the state).
   create_goal   destructive FALSE, idempotent FALSE (a second call adds a second goal).
   update_goal   destructive FALSE (one goal's own members, audited), idempotent TRUE.
   delete_goal   destructive TRUE (the goal and its funding links go), idempotent FALSE
                 (a second call finds no goal and is refused).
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

const Goal = z.object({ id: z.string(), name: z.string() });
type GoalWire = { id: string; name: string };

export const createGoal = defineWriteTool({
  name: "create_goal",
  permissions: ["khipu.goals.write"],
  title: "Create a savings goal",
  description:
    "Add a savings goal with a target in the reporting currency, an optional target date and the accounts that fund it. "
    + "With no `funded_by` the goal is legitimate but reports no progress. An account funds at most one goal, and some kinds of account cannot fund one: refused with the reason. "
    + "Calling it again adds a second goal. Needs the khipu.goals.write Permission.",
  inputSchema: z.object({
    name: z.string().min(1),
    target: z.number().positive().describe("In the reporting currency."),
    target_date: z.string().date().optional().describe("YYYY-MM-DD."),
    funded_by: z.array(z.string().min(1)).optional().describe("Ids of the accounts that fund it."),
  }),
  resultSchema: z.object({ goal: Goal }),
  annotations: { destructiveHint: false, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<GoalWire>((c) => c.POST("/goals", {
      params: writeParams(w),
      body: {
        name: args.name, target: args.target,
        ...(args.target_date !== undefined ? { target_date: args.target_date } : {}),
        ...(args.funded_by !== undefined ? { funded_by: args.funded_by } : {}),
      },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { goal: { id: r.data.id, name: r.data.name } } };
  },
  summarise: (r) => `goal "${r.goal.name}" (${r.goal.id}) is added.`,
});

export const updateGoal = defineWriteTool({
  name: "update_goal",
  permissions: ["khipu.goals.write"],
  title: "Change a savings goal",
  description:
    "Change a goal's name, target, target date (null clears it) or funding accounts. Send only what changes; what is left out, `funded_by` included, stays as stored. "
    + "A `funded_by` list REPLACES the funding accounts. Same arguments always leave the same state. Needs the khipu.goals.write Permission.",
  inputSchema: z.object({
    goal_id: z.string().min(1),
    name: z.string().min(1).optional(),
    target: z.number().positive().optional(),
    target_date: z.string().date().nullable().optional().describe("YYYY-MM-DD, or null to clear the date."),
    funded_by: z.array(z.string().min(1)).optional().describe("Replaces the funding accounts."),
  }),
  resultSchema: z.object({ goal: Goal }),
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const { goal_id, ...patch } = args;
    const body = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const r = await api.request<GoalWire>((c) => c.PATCH("/goals/{id}", {
      params: { path: { id: goal_id }, ...writeParams(w) },
      headers: { "content-type": "application/merge-patch+json" },
      body,
    }));
    if (!r.ok) return r;
    return { ok: true, data: { goal: { id: r.data.id, name: r.data.name } } };
  },
  summarise: (r) => `goal "${r.goal.name}" (${r.goal.id}) is updated.`,
});

export const deleteGoal = defineWriteTool({
  name: "delete_goal",
  permissions: ["khipu.goals.write"],
  title: "Delete a savings goal",
  description:
    "Delete a goal and its funding links; the accounts and their transactions are untouched. The preview shows what the deletion would remove. "
    + "Needs the khipu.goals.write Permission.",
  inputSchema: z.object({ goal_id: z.string().min(1) }),
  resultSchema: z.object({ deleted: DeletedResult }),
  annotations: { destructiveHint: true, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<DeletedWire>((c) => c.DELETE("/goals/{id}", {
      params: { path: { id: args.goal_id }, ...writeParams(w) },
    }));
    if (!r.ok) return r;
    return { ok: true, data: { deleted: deletedResult(r.data) } };
  },
  summarise: (r) => `goal ${r.deleted.id} is removed.${describeEffects(r.deleted)}`,
});
