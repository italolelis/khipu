/* ---------------------------------------------------------------------------
   `add_transaction`, `delete_transaction`, `delete_subscription`: the hand-kept rows a
   person adds and removes (ADR-0012). Mirror `POST /transactions`,
   `DELETE /transactions/{id}` and `DELETE /subscriptions/{id}`.

   ONLY WHAT WAS TYPED IN CAN BE DELETED. A Transaction from a bank is refused by the API
   with `422`, because the next sync would bring it back; the description says what to do
   instead. Deleting a subscription releases its charges, which are bank rows and stay;
   one that simply ended keeps its history with `end_subscription`.

   ANNOTATIONS, DECIDED. add_transaction destructive FALSE, idempotent FALSE (a second call
   adds a second row). Both deletes destructive TRUE, idempotent TRUE.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { formatMoney } from "../figures.js";
import { deletedResult, DeletedResult, describeEffects, writeParams } from "../write-params.js";
import { defineWriteTool } from "../write.js";

type DeletedWire = Parameters<typeof deletedResult>[0];
const Deleted = z.object({ deleted: DeletedResult });

const Row = z.object({
  id: z.number(), account_id: z.string(), date: z.string(), amount: z.number(), currency: z.string(), description: z.string(),
  counterparty: z.string().optional(), category_id: z.string().optional(), note: z.string().optional(),
});

export const addTransaction = defineWriteTool({
  name: "add_transaction",
  title: "Enter a transaction by hand",
  description:
    "Enter a Transaction no bank will report, such as cash spent. `amount` is signed, in the account's currency: money out is NEGATIVE. "
    + "Do not use it on an account that syncs, or the same payment is counted twice. Calling it again adds a second one. No money moves. Needs the khipu.transactions.write Permission.",
  permissions: ["khipu.transactions.write"],
  inputSchema: z.object({
    account_id: z.string().describe("From list_accounts."), date: z.string().describe("YYYY-MM-DD."),
    amount: z.number(), description: z.string().min(1),
    counterparty: z.string().optional(), category_id: z.string().optional().describe("From list_categories."), note: z.string().optional(),
  }),
  resultSchema: z.object({ transaction: Row }),
  annotations: { destructiveHint: false, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<z.infer<typeof Row>>((c) => c.POST("/transactions", { params: writeParams(w), body: args }));
    return r.ok ? { ok: true, data: { transaction: Row.parse(dropNulls(r.data)) } } : r;
  },
  summarise: ({ transaction: t }) => `transaction ${t.id}, ${formatMoney(t)} on ${t.date} ("${t.description}"), is entered.`,
});

export const deleteTransaction = defineWriteTool({
  name: "delete_transaction",
  title: "Delete a hand-entered transaction",
  description:
    "Delete a Transaction that was typed in by hand (`is_manual`). One that came from a bank or a file is refused, because the next sync would bring it back: mark it internal with update_transaction to take it out of spending. "
    + "Needs the khipu.transactions.write Permission.",
  permissions: ["khipu.transactions.write"],
  inputSchema: z.object({ transaction_id: z.number().int().positive().describe("From search_transactions.") }),
  resultSchema: Deleted,
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<DeletedWire>((c) => c.DELETE("/transactions/{id}", { params: { path: { id: args.transaction_id }, ...writeParams(w) } }));
    return r.ok ? { ok: true, data: { deleted: deletedResult(r.data) } } : r;
  },
  summarise: (r) => `transaction ${r.deleted.id} is deleted.${describeEffects(r.deleted)}`,
});

export const deleteSubscription = defineWriteTool({
  name: "delete_subscription",
  title: "Delete a tracked subscription",
  description:
    "Delete a tracked subscription that should never have been there. Its charges stay as ordinary Transactions, and its price history is lost: one that has simply stopped is ended instead (end_subscription). "
    + "Changes Khipu's record only: it does NOT cancel the service with the provider. Needs the khipu.subscriptions.write Permission.",
  permissions: ["khipu.subscriptions.write"],
  inputSchema: z.object({ subscription_id: z.number().int().positive().describe("From list_subscriptions.") }),
  resultSchema: Deleted,
  annotations: { destructiveHint: true, idempotentHint: true },
  async send(args, api, w) {
    const r = await api.request<DeletedWire>((c) => c.DELETE("/subscriptions/{id}", { params: { path: { id: args.subscription_id }, ...writeParams(w) } }));
    return r.ok ? { ok: true, data: { deleted: deletedResult(r.data) } } : r;
  },
  summarise: (r) => `subscription ${r.deleted.id} is no longer tracked.${describeEffects(r.deleted)} The provider has not been told.`,
});
