/* ---------------------------------------------------------------------------
   `categorise_transaction`: mirrors `PATCH /transactions/{id}` with only `category_id`
   (ADR-0012). The first write tool; the mechanism is `defineWriteTool`.

   ANNOTATIONS, DECIDED. destructive FALSE: it replaces one field on one row, the old
   value is in the audit log and a second call restores it, and the preview-then-confirm
   step already gates it; `destructiveHint` is for operations that lose something a
   person cannot get back (create_rule re-files history, so it is true). idempotent
   TRUE: the same arguments leave the same state, which is also why the API's replay is
   harmless here.

   A category set this way is a HAND DECISION: no rule overwrites it. The description
   says so, because it is what makes this tool different from adding a rule.

   THE ANSWER CARRIES NO BARE NULL: the API's `category_id: null` becomes a `NONE`
   category with its reason, and the counterparty is left out.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { categoryRef, CategoryRef, describeCategory, formatMoney, Money } from "../figures.js";
import { defineWriteTool } from "../write.js";

const Result = z.object({
  transaction_id: z.number().int(),
  date: z.string(),
  description: z.string(),
  amount: Money,
  category: CategoryRef,
  hand_decision: z.boolean().describe("True when a person chose the category, so no rule overwrites it."),
});

type Wire = {
  id: number; date: string; description: string; amount: number; currency: string;
  category_id: string | null; manual_category: boolean;
};

export const categoriseTransaction = defineWriteTool({
  name: "categorise_transaction",
  title: "Categorise a transaction",
  description:
    "Set, or clear, the Category of one Transaction. A Category set this way is a hand decision: no rule will overwrite it. "
    + "Pass `category_id: null` to clear it. Same arguments always leave the same state. "
    + "To categorise many transactions by a pattern, use create_rule instead. "
    + "Needs the khipu.transactions.write Permission.",
  permissions: ["khipu.transactions.write"],
  inputSchema: z.object({
    transaction_id: z.number().int().positive().describe("The Transaction's id, as other tools return it."),
    category_id: z.string().min(1).nullable().describe("The Category's id to file it under, or null to clear the category."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<Wire>((c) => c.PATCH("/transactions/{id}", {
      params: {
        path: { id: args.transaction_id },
        query: w.dryRun ? { dry_run: true } : {},
        header: w.idempotencyKey ? { "Idempotency-Key": w.idempotencyKey } : {},
      },
      headers: { "content-type": "application/merge-patch+json" },
      body: { category_id: args.category_id },
    }));
    if (!r.ok) return r;
    const t = r.data;
    return {
      ok: true,
      data: {
        transaction_id: t.id, date: t.date, description: t.description,
        amount: { amount: t.amount, currency: t.currency },
        category: categoryRef(t.category_id, "the category is cleared"),
        hand_decision: t.manual_category,
      },
    };
  },
  summarise: (r) =>
    `transaction ${r.transaction_id} "${r.description}" (${formatMoney(r.amount)}, ${r.date}) is filed under ${describeCategory(r.category)}.`,
});
