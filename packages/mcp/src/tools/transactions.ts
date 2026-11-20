/* ---------------------------------------------------------------------------
   `search_transactions`: mirrors `GET /transactions` (ADR-0012). ONE PAGE PER CALL.

   The API pages by an opaque cursor and hands it back as a `next` LINK. The tool
   returns only the cursor (`next_cursor`), because a model that is given a path may
   try to edit it, and a cursor is valid only with the filters it was issued for. It is
   passed back untouched; the tool never builds one.

   `count` and `totals` are the API's, which describe the WHOLE filtered set and not the
   page. The summary quotes them and says how many rows this page holds, so a model
   never adds up the visible rows and calls that the total. Totals are per currency and
   never summed across currencies.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { dropNulls } from "../compact.js";
import { formatMoney } from "../figures.js";
import { defineTool, success } from "../tool.js";

const Transaction = z.object({
  id: z.number(),
  account_id: z.string(),
  date: z.string(),
  amount: z.number(),
  currency: z.string(),
  description: z.string(),
  counterparty: z.string().optional(),
  category_id: z.string().optional(),
  is_internal: z.boolean(),
  manual_category: z.boolean(),
  is_manual: z.boolean(),
  note: z.string().optional(),
  subscription_id: z.number().optional(),
});

export const TransactionPage = z.object({
  items: z.array(Transaction),
  next_cursor: z.string().optional(),
  count: z.number(),
  totals: z.array(z.object({ currency: z.string(), amount: z.number() })),
});

const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${what} is YYYY-MM-DD`);

type Wire = { items: Array<z.infer<typeof Transaction>>; next?: string; count: number; totals: Array<{ currency: string; amount: number }> };

/** The `cursor` of the link the API gave as `next`; undefined on the last page. */
const cursorOf = (next: string | undefined): string | undefined =>
  next ? new URL(next, "http://khipu.invalid").searchParams.get("cursor") ?? undefined : undefined;

export const searchTransactions = defineTool({
  name: "search_transactions",
  title: "Search transactions",
  description:
    "The owner's transactions, newest first, filtered and paged. Filters combine: `from` and `to` (inclusive dates), `account_id`, "
    + "`category_id` (that category and everything beneath it, or `none` for uncategorised), `bucket` (FIXED, INVEST, VARIABLE or INCOME) and `text` (found in the description or counterparty, ignoring case). "
    + "Returns one page of at most `limit` rows (default 50, max 200). `count` and `totals` describe the WHOLE filtered set, not this page, with one total per currency and never summed across currencies. "
    + "To read on, call again with the same filters and `next_cursor`; it is absent on the last page. A cursor is opaque and only valid with the filters it was issued for. "
    + "Amounts are signed, in the row's own currency; money out is negative. A fact that is not recorded (`note`, `counterparty`) is omitted, not null. "
    + "Needs the khipu.transactions.read Permission.",
  permissions: ["khipu.transactions.read"],
  inputSchema: z.object({
    from: date("from").optional(),
    to: date("to").optional(),
    account_id: z.string().min(1).optional(),
    category_id: z.string().min(1).optional(),
    bucket: z.string().min(1).optional(),
    text: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().min(1).max(512).optional(),
  }),
  outputSchema: TransactionPage,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    const query = {
      from: args.from, to: args.to, account_id: args.account_id, category_id: args.category_id,
      bucket: args.bucket, q: args.text, limit: args.limit, cursor: args.cursor,
    };
    const r = await api.request<Wire>((c) => c.GET("/transactions", { params: { query } }));
    if (!r.ok) return r.result;
    const { next, ...rest } = r.data;
    const next_cursor = cursorOf(next);
    const page = dropNulls({ ...rest, ...(next_cursor ? { next_cursor } : {}) });
    const totals = page.totals.length
      ? page.totals.map((t) => formatMoney(t)).join(", ")
      : "nothing";
    return success(
      page,
      `${page.count} transaction(s) match, totalling ${totals} across all pages; this page has ${page.items.length}${next_cursor ? " and more follow (next_cursor)" : " and is the last"}.`,
    );
  },
});
