/* ---------------------------------------------------------------------------
   `listTransactions` — THE API'S VIEW OF THE TRANSACTIONS LIST, AND THE
   TEMPLATE FOR EVERY LIST ENDPOINT AFTER IT (khipu-private#243).

   It calls the SAME Operation the /transactions page calls, so the screen and an
   agent cannot disagree about which rows match or what they come to. This file
   does three things the Operation must not know about a transport:

     - NAME THE FIELD. The spec validates types, formats and ranges before a
       handler runs (`limit` 1..200, `from` a date). What a schema cannot say is
       checked here and refused as `invalid-request` with the same
       `query.<name>` locations the spec's own failures use: a bucket outside the
       set, `from` after `to`, a cursor that is not this request's.
     - TURN THE CURSOR INTO A LINK. Zalando 161 wants `next` as a hyperlink, so
       the Operation's opaque cursor becomes the same request URL with `cursor`
       replaced, every other parameter carried along. A client follows it and
       never builds one.
     - SPEAK SNAKE_CASE, with the bucket in the wire's UPPER_SNAKE (240) and the
       domain's lowercase kept on the inside.
--------------------------------------------------------------------------- */
import { listTransactions as listTransactionsOp, InvalidCursor, type TransactionRow } from "@/services/transactions";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import type { components } from "../generated/openapi";

type WireTransaction = components["schemas"]["Transaction"];

const BUCKETS = ["fixed", "invest", "variable", "income"] as const;

export function toWire(t: TransactionRow): WireTransaction {
  return {
    id: t.id,
    account_id: t.accountId,
    date: t.date,
    amount: t.amount,
    currency: t.currency,
    description: t.description,
    counterparty: t.counterparty,
    category_id: t.categoryId,
    is_internal: t.isInternal,
    manual_category: t.manualCategory,
    is_manual: t.isManual,
    note: t.note,
    subscription_id: t.subscriptionId,
    country: t.country,
    original_amount: t.originalAmount,
    original_currency: t.originalCurrency,
  };
}

const invalid = (location: string, message: string) =>
  new ApiProblem("invalid-request", `${location} ${message}`, { errors: [{ location, message }] });

export const listTransactions: Handler<"listTransactions"> = async ({ request, ctx, query }) => {
  const bucket = query.bucket === undefined ? undefined
    : BUCKETS.find((b) => b.toUpperCase() === query.bucket);
  if (query.bucket !== undefined && !bucket) {
    throw invalid("query.bucket", `must be one of ${BUCKETS.map((b) => b.toUpperCase()).join(", ")}.`);
  }
  if (query.from && query.to && query.from > query.to) {
    throw invalid("query.from", "must not be after `to`.");
  }

  let out;
  try {
    out = await listTransactionsOp(need(ctx), {
      filter: {
        from: query.from, to: query.to, accountId: query.account_id,
        categoryId: query.category_id, bucket, q: query.q,
      },
      limit: query.limit,
      cursor: query.cursor,
    });
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }

  let next: string | undefined;
  if (out.next) {
    const url = new URL(request.url);
    url.searchParams.set("cursor", out.next);
    next = `${url.pathname}${url.search}`;
  }
  return {
    status: 200,
    body: {
      items: out.rows.map(toWire),
      ...(next ? { next } : {}),
      count: out.total,
      totals: out.totals,
    },
  };
};

/* --------------------------------- one row (#195) --------------------------- */

const upper = <T extends string>(v: T) => v.toUpperCase() as Uppercase<T>;

export const getTransaction: Handler<"getTransaction"> = async ({ ctx, path }) => {
  const { transaction, filing } = await getTransactionOp(need(ctx), { id: path.id });
  return {
    status: 200,
    body: {
      ...toWire(transaction),
      filing: {
        merchant: filing.merchant,
        filed_by: upper(filing.filedBy),
        rule: filing.rule ? { ...filing.rule, author: filing.rule.author === "model" ? "MODEL" : "READER" } : null,
        merchant_matches: filing.merchantMatches,
        bucket: filing.bucket === null ? null : filing.bucket.toUpperCase(),
        transfer: filing.transfer ? {
          reason: filing.transfer.reason === null ? null : upper(filing.transfer.reason),
          peer_account_id: filing.transfer.peerAccountId,
        } : null,
        splits: filing.splits.map(toWireSplit),
      },
    },
  };
};

/* ---------------------------------------------------------------------------
   THE WRITES (khipu-private#244). Each calls the Operation the transactions screen calls and
   reports what came back; `writes.ts` says how dry runs and replays are marked.
   A refusal (`OperationRefused`, `OperationNotFound`) is turned into a Problem by
   the dispatcher, so an id that is another user's is a 404 for every verb.
   The Operation hands back the row from inside its own transaction, so a dry run
   answers with the row the real call would have made.
--------------------------------------------------------------------------- */
import {
  applyTransactionCategory, type CategoryApplyTo,
  createManualTransaction, createRuleFromTransaction, deleteManualTransaction as deleteManualTransactionOp,
  getTransaction as getTransactionOp,
  getTransactionSplits as getTransactionSplitsOp, replaceTransactionSplits as replaceTransactionSplitsOp,
  updateTransaction as updateTransactionOp, type SplitPart,
} from "@/services/transactions";
import { memberLocation, writeCall, deleted } from "./writes";

const toWireSplit = (p: SplitPart) => ({ category_id: p.categoryId, amount: p.amount, note: p.note });

export const updateTransaction: Handler<"updateTransaction"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateTransactionOp(need(ctx), {
    id: path.id,
    patch: {
      ...(body.category_id !== undefined ? { categoryId: body.category_id } : {}),
      ...(body.is_internal !== undefined ? { isInternal: body.is_internal } : {}),
    },
  }, w.options);
  return { status: 200, body: { ...toWire(out.transaction), ...w.marker() }, headers: w.headers() };
};

export const createTransaction: Handler<"createTransaction"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createManualTransaction(need(ctx), {
    accountId: body.account_id, date: body.date, amount: body.amount, description: body.description,
    counterparty: body.counterparty, categoryId: body.category_id, note: body.note,
  }, w.options);
  return {
    status: 201,
    body: { ...toWire(out.transaction), ...w.marker() },
    headers: { location: memberLocation(request, String(out.transaction.id)), ...w.headers() },
  };
};

export const deleteManualTransaction: Handler<"deleteManualTransaction"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteManualTransactionOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

export const getTransactionSplits: Handler<"getTransactionSplits"> = async ({ ctx, path }) => {
  const parts = await getTransactionSplitsOp(need(ctx), { id: path.id });
  return { status: 200, body: { items: parts.map(toWireSplit) } };
};

export const replaceTransactionSplits: Handler<"replaceTransactionSplits"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await replaceTransactionSplitsOp(need(ctx), {
    id: path.id,
    parts: body.items.map((p) => ({ categoryId: p.category_id, amount: p.amount, note: p.note })),
  }, w.options);
  return { status: 200, body: { items: out.parts.map(toWireSplit), ...w.marker() }, headers: w.headers() };
};

export const createTransactionRule: Handler<"createTransactionRule"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createRuleFromTransaction(need(ctx), {
    transactionId: path.id, categoryId: body.category_id, pattern: body.pattern,
  }, w.options);
  return {
    status: 201,
    body: {
      id: out.id, pattern: out.pattern, category_id: out.categoryId,
      recategorised: out.recategorised, ...w.marker(),
    },
    headers: w.headers(),
  };
};

/* ---------------------------------------------------------------------------
   NEEDS REVIEW (khipu-private#414). The queue and the settlement behind the Review tab; the
   Operations are `services/review.ts`, which the screen's actions call too.
--------------------------------------------------------------------------- */
import { getNeedsReview as getNeedsReviewOp, settleReviewGroup as settleReviewGroupOp } from "@/services/review";

export const getNeedsReview: Handler<"getNeedsReview"> = async ({ ctx, query }) => {
  const out = await getNeedsReviewOp(need(ctx), { limit: query.limit });
  return {
    status: 200,
    body: {
      items: out.groups.map((g) => ({
        merchant_key: g.merchantKey, merchant: g.merchant, currency: g.currency,
        count: g.count, first: g.first, last: g.last, total: g.total,
      })),
      group_count: out.groupCount ?? 0,
      row_count: out.rowCount,
      model_rules: out.modelRules.map((m) => ({
        rule_id: m.ruleId, pattern: m.pattern, match_field: m.matchField,
        category_id: m.categoryId, category_name: m.categoryName, filed: m.filed,
      })),
      review_count: out.reviewCount,
    },
  };
};

export const settleReviewGroup: Handler<"settleReviewGroup"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await settleReviewGroupOp(need(ctx), {
    merchantKey: body.merchant_key, currency: body.currency, categoryId: body.category_id, future: body.future,
  }, w.options);
  return {
    status: 200,
    body: { filed: out.filed, ...(out.ruleId !== null ? { rule_id: out.ruleId } : {}), ...w.marker() },
    headers: w.headers(),
  };
};

/* ---------------------------------------------------------------------------
   `createTransactionCategorisation` (khipu-private#419) IS THE DRAWER'S WRITE. The screen's
   preview is this call with `dry_run`, so the totals delta an agent reads is the
   one a reader sees. The wire speaks UPPER_SNAKE for `apply_to` and the bucket.
--------------------------------------------------------------------------- */
const APPLY_TO: Record<string, CategoryApplyTo> = { ONE: "one", MERCHANT: "merchant", FUTURE: "future" };

export const createTransactionCategorisation: Handler<"createTransactionCategorisation"> =
  async ({ ctx, path, query, headers, body }) => {
    const w = writeCall({ query, headers });
    const applyTo = APPLY_TO[body.apply_to];
    if (!applyTo) throw invalid("body.apply_to", "must be one of ONE, MERCHANT, FUTURE.");
    const out = await applyTransactionCategory(need(ctx), {
      id: path.id, categoryId: body.category_id ?? null, applyTo,
    }, w.options);
    return {
      status: 200,
      body: {
        apply_to: body.apply_to, ids: out.ids, rule_id: out.ruleId,
        totals_delta: out.delta.map((d) => ({ ...d, bucket: d.bucket.toUpperCase() })),
        ...w.marker(),
      },
      headers: w.headers(),
    };
  };
