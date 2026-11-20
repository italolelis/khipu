/* ---------------------------------------------------------------------------
   `split_transaction`: mirrors `PUT /transactions/{id}/splits` (ADR-0012). Replaces the
   parts wholesale; an empty list removes the split.

   ANNOTATIONS, DECIDED. destructive TRUE: replacing discards the previous parts (and
   their Categories and notes) and clears the transaction's own Category while it is
   split. idempotent TRUE: the same parts leave the same state.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { categoryRef, CategoryRef } from "../figures.js";
import { writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

const Result = z.object({
  transaction_id: z.number().int(),
  parts: z.array(z.object({
    category: CategoryRef,
    amount: z.number().describe("Signed like the transaction, in its currency."),
    note: z.string().optional(),
  })),
  split: z.boolean().describe("False when the transaction is not split (the parts were emptied)."),
});

type Wire = { items: { category_id: string | null; amount: number; note?: string | null }[] };

export const splitTransaction = defineWriteTool({
  name: "split_transaction",
  permissions: ["khipu.transactions.write"],
  title: "Split a transaction across categories",
  description:
    "Divide one Transaction into parts, each with its own Category, replacing any split it already has. "
    + "At least two parts, none zero, all in the direction of the transaction, adding up to its amount to the cent, or the call is refused saying by how much it is out. "
    + "An empty `parts` removes the split. The transaction's own Category is cleared while it is split. Same parts always leave the same state. "
    + "Needs the khipu.transactions.write Permission.",
  inputSchema: z.object({
    transaction_id: z.number().int().positive().describe("The Transaction's id."),
    parts: z.array(z.object({
      category_id: z.string().min(1).nullable().describe("The part's Category id, or null for uncategorised."),
      amount: z.number().describe("Signed like the transaction: money out is negative."),
      note: z.string().optional(),
    })).max(50).describe("The new parts, in order. Empty removes the split."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<Wire>((c) => c.PUT("/transactions/{id}/splits", {
      params: { path: { id: args.transaction_id }, ...writeParams(w) },
      body: { items: args.parts.map((p) => ({ category_id: p.category_id, amount: p.amount, ...(p.note !== undefined ? { note: p.note } : {}) })) },
    }));
    if (!r.ok) return r;
    return {
      ok: true,
      data: {
        transaction_id: args.transaction_id,
        parts: r.data.items.map((p) => ({
          category: categoryRef(p.category_id, "uncategorised"),
          amount: p.amount,
          ...(p.note ? { note: p.note } : {}),
        })),
        split: r.data.items.length > 0,
      },
    };
  },
  summarise: (r) =>
    r.split ? `transaction ${r.transaction_id} is divided into ${r.parts.length} parts.` : `transaction ${r.transaction_id} is not split.`,
});
