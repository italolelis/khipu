/* ---------------------------------------------------------------------------
   `create_subscription`, `update_subscription` and `end_subscription`: mirror
   `POST /subscriptions` and `PATCH /subscriptions/{id}` (ADR-0012). Record a recurring
   commitment by hand, keep its terms, and mark it ended.

   ENDING IS A PATCH, NEVER A DELETE. `end_subscription` sends `status: ENDED` with the
   date, exactly what the app's own "mark as ended" does (`endSubscription` in the
   Service). A delete would release the attached charges into the unassigned pool and
   lose the price history; an ended row keeps both and can be revived.

   THESE TOOLS CHANGE KHIPU'S RECORD AND NOTHING ELSE. A tracked subscription is a note
   the owner keeps about money they have committed; writing it never charges a payment
   method, contacts the provider or cancels the service. The descriptions say so,
   because "end a subscription" read by a model could otherwise sound like a promise
   the tool cannot keep.

   THE ANSWER IS THE ROW AS `list_subscriptions` READS IT: the API's own figures,
   renewal decision included, so a write is never followed by a figure the MCP server
   worked out for itself (validation and renewal dates are the Service's, once).

   ANNOTATIONS, DECIDED.
   create_subscription  destructive FALSE, idempotent FALSE (a second call adds a second row).
   update_subscription  destructive FALSE (one row's own terms, the old ones in the audit
                        log), idempotent TRUE (the same patch leaves the same row).
   end_subscription     destructive FALSE (status and date only; history and charges stay,
                        and the opposite patch revives it), idempotent TRUE.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { writeParams } from "../write-params.js";
import type { Api, Outcome } from "../api.js";
import { defineWriteTool, type WriteCall } from "../write.js";
import { Subscription } from "./subscriptions.js";

type Wire = z.infer<typeof Subscription> & { dry_run?: boolean };

/** The row without the dry-run marker (the envelope already says PREVIEW) and without nulls. */
const asResult = ({ dry_run: _dryRun, ...row }: Wire) => ({ subscription: dropNulls(row) });

const Result = z.object({ subscription: Subscription });

/** `PATCH /subscriptions/{id}` with a merge patch: both update and end are one. */
async function patch(api: Api, w: WriteCall, id: number, body: Record<string, unknown>): Promise<Outcome<z.infer<typeof Result>>> {
  const r = await api.request<Wire>((c) => c.PATCH("/subscriptions/{id}", {
    params: { path: { id }, ...writeParams(w) },
    headers: { "content-type": "application/merge-patch+json" },
    body,
  }));
  return r.ok ? { ok: true, data: asResult(r.data) } : r;
}

/* THE ARGUMENTS ARE DESCRIBED, NOT VALIDATED, HERE. Cycle, currency, dates and the price
   are checked by the API, which is where the app's own form is checked too, and a refusal
   names the field (`errors.ts`). Copying the cycle list into a zod enum would make it a
   second list that refuses a cycle the API has since learned; a stricter price rule (this
   first said `positive()`) refused the free plan the app accepts. */
const SubscriptionId = z.number().int().positive().describe("The subscription's `id`, as list_subscriptions returns it.");
const CYCLES = "WEEKLY, FORTNIGHTLY, MONTHLY, QUARTERLY, HALF_YEARLY, YEARLY, TWO_YEARLY or THREE_YEARLY";
const field = {
  name: z.string().min(1).describe("What the owner calls it, e.g. the provider's name."),
  amount: z.number().min(0).describe("The price of ONE charge, in `currency` (for a YEARLY cycle, the yearly price). 0 for a free plan."),
  currency: z.string().describe("ISO 4217 code in capitals, e.g. EUR or USD. It need not be the reporting currency."),
  cycle: z.string().describe(`How often it charges: ${CYCLES}.`),
  anchor_on: z.string().describe("YYYY-MM-DD: the date of one charge, past or future. Renewals are counted from it."),
  category_id: z.string().describe("The Category its charges are filed under, from list_categories."),
  note: z.string().describe("Free text the owner keeps with it."),
};

export const createSubscription = defineWriteTool({
  name: "create_subscription",
  permissions: ["khipu.subscriptions.write"],
  title: "Track a subscription",
  description:
    "Record a recurring commitment the owner pays (a subscription, membership, insurance or bill) with its price per charge, currency, billing cycle and the date one charge falls on (`anchor_on`), from which the next renewal is worked out. "
    + "Changes Khipu's record only: nothing is charged, no provider is contacted. Answers with the stored subscription and its `id`. "
    + "Calling it again adds a second subscription. Needs the khipu.subscriptions.write Permission.",
  inputSchema: z.object({
    name: field.name, amount: field.amount, currency: field.currency, cycle: field.cycle, anchor_on: field.anchor_on,
    category_id: field.category_id.optional(),
    note: field.note.optional(),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: false, idempotentHint: false },
  async send(args, api, w) {
    const r = await api.request<Wire>((c) => c.POST("/subscriptions", { params: writeParams(w), body: args }));
    if (!r.ok) return r;
    return { ok: true, data: asResult(r.data) };
  },
  summarise: (r) => `subscription "${r.subscription.name}" (${r.subscription.id}) is tracked.`,
});

export const updateSubscription = defineWriteTool({
  name: "update_subscription",
  permissions: ["khipu.subscriptions.write"],
  title: "Change a tracked subscription",
  description:
    "Change a tracked subscription's name, price, currency, billing cycle, billing anchor, Category or note, by its `subscription_id`. Send only what changes; what is left out stays as stored, and null clears the Category or the note. "
    + "Changes Khipu's record only: the provider is not told and nothing is charged. Same arguments always leave the same state. "
    + "Needs the khipu.subscriptions.write Permission.",
  inputSchema: z.object({
    subscription_id: SubscriptionId,
    name: field.name.optional(), amount: field.amount.optional(), currency: field.currency.optional(),
    cycle: field.cycle.optional(), anchor_on: field.anchor_on.optional(),
    category_id: field.category_id.nullable().optional().describe("A Category id, or null to leave it unfiled."),
    note: field.note.nullable().optional().describe("New text, or null to clear the note."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    const { subscription_id, ...changes } = args;
    // Undefined is "left out"; null is kept, because in a merge patch it means "clear".
    return patch(api, w, subscription_id, Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)));
  },
  summarise: (r) => `subscription "${r.subscription.name}" (${r.subscription.id}) is updated.`,
});

export const endSubscription = defineWriteTool({
  name: "end_subscription",
  permissions: ["khipu.subscriptions.write"],
  title: "Mark a tracked subscription ended",
  description:
    "Mark a tracked subscription as ended on `ended_on`, the date it stopped. Its price history and the charges attached to it are kept; it stays in list_subscriptions with status ENDED. "
    + "This changes Khipu's record only: it does NOT cancel the service with the provider, and nothing is charged or refunded. Same arguments always leave the same state. "
    + "Needs the khipu.subscriptions.write Permission.",
  inputSchema: z.object({
    subscription_id: SubscriptionId,
    ended_on: z.string().describe("YYYY-MM-DD: the day it stopped, or will stop."),
  }),
  resultSchema: Result,
  annotations: { destructiveHint: false, idempotentHint: true },
  async send(args, api, w) {
    return patch(api, w, args.subscription_id, { status: "ENDED", ended_on: args.ended_on });
  },
  summarise: (r) => `subscription "${r.subscription.name}" (${r.subscription.id}) is recorded as ended on ${r.subscription.ended_on}; its charges and history stay. The provider has not been told.`,
});
