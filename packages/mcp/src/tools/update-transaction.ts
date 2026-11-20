/* ---------------------------------------------------------------------------
   `update_transaction`: mirrors `PATCH /transactions/{id}` with only `is_internal`
   (ADR-0012). Marking a row as money that only moved between the owner's own accounts
   takes it out of spending and income; the Category is `categorise_transaction`'s job.

   ANNOTATIONS, DECIDED. destructive FALSE: one flag on one row, audited, and the
   opposite call restores it. idempotent TRUE: the same flag leaves the same state.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { categoryRef, CategoryRef, formatMoney, Money } from "../figures.js";
import { writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

const Result = z.object({
  transaction_id: z.number().int(),
  date: z.string(),
  description: z.string(),
  amount: Money,
  is_internal: z.boolean(),
  category: CategoryRef,
});

type Wire = {
  id: number; date: string; description: string; amount: number; currency: string;
  category_id: string | null; is_internal: boolean;
};

export const updateTransaction = defineWriteTool({
  name: "update_transaction",
  permissions: ["khipu.transactions.write"],
  title: "Mark a transaction internal or not",
  description:
    "Mark one Transaction as an internal transfer (money that only moved between the owner's own accounts, so it counts as neither spending nor income), or mark it as not internal. "
    + "Changes that one flag only; to set a Category use categorise_transaction. Same arguments always leave the same state. "
    + "Needs the khipu.transactions.write Permission.",
  inputSchema: z.object({
    transaction_id: z.number().int().positive().describe("The Transaction's id, as other tools return it."),
    is_internal: z.boolean().describe("True to mark it an internal transfer, false to count it as spending or income again."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<Wire>((c) => c.PATCH("/transactions/{id}", {
      params: { path: { id: args.transaction_id }, ...writeParams(w) },
      headers: { "content-type": "application/merge-patch+json" },
      body: { is_internal: args.is_internal },
    }));
    if (!r.ok) return r;
    const t = r.data;
    return {
      ok: true,
      data: {
        transaction_id: t.id, date: t.date, description: t.description,
        amount: { amount: t.amount, currency: t.currency },
        is_internal: t.is_internal,
        category: categoryRef(t.category_id, "uncategorised, or split across categories"),
      },
    };
  },
  summarise: (r) =>
    `transaction ${r.transaction_id} "${r.description}" (${formatMoney(r.amount)}, ${r.date}) ${r.is_internal ? "is an internal transfer" : "counts as spending or income"}.`,
});
