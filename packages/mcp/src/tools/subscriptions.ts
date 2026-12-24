/* ---------------------------------------------------------------------------
   `list_subscriptions`: mirrors `GET /subscriptions` (ADR-0012). Every recurring
   commitment, most expensive per year first. Where charges are attached, the API reads
   price and rhythm from them rather than from what was typed, and the tool relays that.
   An unpriced one has its amounts WITHHELD with the reason; amounts of different
   currencies are never summed, so the summary counts rows and sums nothing.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { MoneyFigure } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Observed = z.object({
  charges: z.number(),
  first: z.string(),
  last: z.string(),
  lifetime_paid: MoneyFigure,
  price_rose: z.object({ from: z.number(), to: z.number(), pct: z.number(), on: z.string() }).optional(),
  overdue_days: z.number(),
});

const Decision = z.object({
  next_renewal: z.string(),
  next_stoppable: z.boolean(),
  renews_on: z.string(),
  decide_by: z.string(),
  days_left: z.number(),
  cost_of_missing: MoneyFigure,
  lock_in_months: z.number(),
  basis: z.string(),
});

/** One subscription as the API reports it; `subscription-writes.ts` answers with the same shape. */
export const Subscription = z.object({
  id: z.number(),
  name: z.string(),
  kind: z.string(),
  status: z.string(),
  currency: z.string(),
  cycle: z.string(),
  amount: MoneyFigure,
  per_month: MoneyFigure,
  per_year: MoneyFigure,
  trial_amount: MoneyFigure,
  annual_price: MoneyFigure,
  category_id: z.string().optional(),
  account_id: z.string().optional(),
  anchor_on: z.string().optional(),
  started_on: z.string().optional(),
  ended_on: z.string().optional(),
  trial_ends_on: z.string().optional(),
  notice_days: z.number(),
  min_term_months: z.number().optional(),
  cancel_at_term_only: z.boolean(),
  rollover: z.string(),
  cancel_url: z.string().optional(),
  reference: z.string().optional(),
  provider_contact: z.string().optional(),
  domain: z.string().optional(),
  note: z.string().optional(),
  terms_source: z.string(),
  terms_note: z.string().optional(),
  committed_until: z.string().optional(),
  observed: Observed.optional(),
  decision: Decision.optional(),
});

export const Subscriptions = z.object({ items: z.array(Subscription) });

export const listSubscriptions = defineTool({
  name: "list_subscriptions",
  title: "List subscriptions",
  description:
    "Everything the owner tracks as a recurring commitment (subscriptions, memberships, insurance, bills), most expensive per year first. Not paged. "
    + "`amount`, `per_month`, `per_year`, `trial_amount` and `annual_price` are each KNOWN or WITHHELD with the reason; a subscription with no price has its cost withheld, not zero, and amounts in different currencies are never summed. "
    + "Where charges are attached, the price, rhythm and `observed` come from them, not from what was typed. "
    + "`decision` gives the next date the owner can still act on (`decide_by`), and is omitted when there is none. A fact that is not recorded (dates, notes, URLs) is omitted, not null. "
    + "Needs the khipu.subscriptions.read Permission.",
  permissions: ["khipu.subscriptions.read"],
  inputSchema: z.object({}),
  outputSchema: Subscriptions,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_args, api) {
    const r = await api.request<z.infer<typeof Subscriptions>>((c) => c.GET("/subscriptions"));
    if (!r.ok) return r.result;
    const s = dropNulls(r.data);
    const unpriced = s.items.filter((x) => x.per_year.status === "WITHHELD").length;
    return success(s, `${s.items.length} recurring commitment(s)${unpriced ? `, ${unpriced} with no price (cost withheld)` : ""}.`);
  },
});
