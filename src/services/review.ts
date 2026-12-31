/* ---------------------------------------------------------------------------
   NEEDS REVIEW (khipu-private#414, ADR-0030, ADR-0031): the uncategorised Transactions,
   grouped by merchant, and the one decision that settles a group.

   THE QUEUE IS THE `uncategorised` TAB'S SET, NOT A SECOND DEFINITION OF IT. The
   row count is `transactionViewCounts().uncategorised` itself, so the tab badge,
   the Transactions hero and the queue cannot disagree, and the groups are only
   that set folded by merchant in SQL (`review-groups.sql`), windowed to `limit`
   groups with the true group count alongside. A queue read as a window of rows
   and grouped in the browser is what "A paginated table is paginated by the
   DATABASE" exists to prevent.

   TWO WAYS TO SETTLE A GROUP, AND THE DIFFERENCE IS THE POINT.
     - "Just these" files exactly the group's rows BY HAND (`manualCategory`), the
       same write `updateTransaction` makes, and creates no Rule.
     - "These and future ones" creates a READER Rule for the merchant and applies
       it, so the rows are filed by the Rule (not by hand) and a later import from
       that merchant is filed by it too. The Rule's author is the reader because
       the reader chose it; a model's Rule is khipu-private#417's and never reaches here.

   THE SERVER RESOLVES THE ROWS, the browser names only the merchant and currency.
   A list of ids from a client would be as long as the group and could name rows
   that are not in the queue any more; the group read is scoped by user and
   predicate, so a stale click files what is still unfiled and no more.
--------------------------------------------------------------------------- */
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";
import { createRule } from "./rules";
import type { ReviewGroup } from "@/domain/store";
import { listCategories } from "@/lib/categories";
import { memo } from "@/lib/cache";
import { plural } from "@/lib/format";
import { READER_RULE_PRIORITY } from "@/lib/rules";
import { queryTransactions } from "@/lib/transactions/query";

/** Groups shown at once. The queue past it is one settle away, not a page away. */
export const REVIEW_GROUP_LIMIT = 50;
const MAX_REVIEW_GROUPS = 200;
/** How far back "the Categories you use" looks: about two months of an ordinary ledger. */
const USUAL_FROM = 200;

export type NeedsReview = {
  /** Biggest queue first; at most `limit`. */
  groups: Array<Omit<ReviewGroup, "groupCount">>;
  /** Groups in the whole queue, before the window; null when only the count was asked for. */
  groupCount: number | null;
  /** Transactions in the whole queue: the `uncategorised` tab's count, by construction. */
  rowCount: number;
  /** Rules the model wrote that the reader has not acted on, oldest first. Empty under `countOnly`. */
  modelRules: ModelRuleReview[];
  /**
   * The Categories the reader's latest transactions are filed under, commonest first: what the
   * working card offers as buttons. Their own habit and no guess about the merchant (ADR-0043).
   * Empty under `countOnly`.
   */
  usual: string[];
  /**
   * What the Review tab's badge and hero say: uncategorised Transactions PLUS
   * unconfirmed model Rules. Two kinds of thing awaiting the reader, added on
   * purpose (ADR-0031): a model Rule that filed rows is a decision to check even
   * though no row is left uncategorised. `rowCount` stays the ledger's figure.
   */
  reviewCount: number;
};

export type ModelRuleReview = {
  ruleId: number;
  pattern: string;
  matchField: string;
  /** Null when the Rule marks transfers internal, or its Category is gone. */
  categoryId: string | null;
  categoryName: string | null;
  /** What it filed, per currency (never summed across them). Empty if nothing yet. */
  filed: Array<{ currency: string; count: number; total: number }>;
};

const isUnconfirmedModel = (r: { author: string; confirmed: boolean }) => r.author === "model" && !r.confirmed;

/**
 * HOW MANY THINGS THE REVIEW QUEUE HOLDS: uncategorised rows plus the model's Rules
 * awaiting the reader. The one definition of the figure, so the Transactions tab,
 * the heroes and the rail's count (#102) cannot disagree.
 *
 * MEMOISED PER REQUEST, which is why the rail can afford it. On a Transactions
 * route the frame's layout and the tab strip's layout both ask, and two layouts
 * rendering in one request would otherwise each pay for the same two reads. It is
 * per request and never across requests (`lib/cache.ts`): a count that outlived a
 * categorisation would nag about work already done.
 */
export function reviewQueueCount(scope: Ctx["scope"]): Promise<{ uncategorised: number; reviewCount: number }> {
  return memo(`review-queue-count:${scope.userId}`, async () => {
    const [counts, rules] = await Promise.all([
      scope.store.reports.transactionViewCounts(), scope.store.rules.list(),
    ]);
    return {
      uncategorised: counts.uncategorised,
      reviewCount: counts.uncategorised + rules.filter(isUnconfirmedModel).length,
    };
  });
}

export const getNeedsReview = defineOperation({
  name: "getNeedsReview",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { limit?: number; countOnly?: boolean }): Promise<NeedsReview> => {
    /* `countOnly` is for the tab strip, which draws on every Transactions route and
       needs one scalar. Not in the API: a client that wants the figure reads the
       groups, which carry it. `groupCount` is null then, and not 0, because the
       groups were not read and "none" would be a claim. */
    if (input.countOnly) {
      const { uncategorised, reviewCount } = await reviewQueueCount(ctx.scope);
      return {
        groups: [], groupCount: null, rowCount: uncategorised, modelRules: [], usual: [],
        reviewCount,
      };
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? REVIEW_GROUP_LIMIT) || REVIEW_GROUP_LIMIT, 1), MAX_REVIEW_GROUPS);
    const [rows, counts, rules, filings, categories, latest] = await Promise.all([
      ctx.scope.store.reports.reviewGroups(limit),
      ctx.scope.store.reports.transactionViewCounts(),
      ctx.scope.store.rules.list(),
      ctx.scope.store.reports.modelRuleFilings(),
      listCategories(ctx.scope),
      queryTransactions(ctx.scope, { view: "all", page: 0, pageSize: USUAL_FROM }),
    ]);
    const used = new Map<string, number>();
    for (const { categoryId } of latest.rows) if (categoryId) used.set(categoryId, (used.get(categoryId) ?? 0) + 1);
    /* ONE READ OF THE CATEGORIES, NOT ONE `find` PER PENDING RULE. */
    const nameOf = new Map(categories.map((c) => [c.id, c.name]));
    const pending = rules.filter(isUnconfirmedModel).sort((a, b) => a.id - b.id);
    const modelRules: ModelRuleReview[] = pending.map((r) => ({
      ruleId: r.id, pattern: r.pattern, matchField: r.matchField, categoryId: r.categoryId,
      categoryName: r.categoryId ? (nameOf.get(r.categoryId) ?? null) : null,
      filed: filings.filter((f) => f.ruleId === r.id)
        .map(({ currency, count, total }) => ({ currency, count, total })),
    }));
    return {
      modelRules, reviewCount: counts.uncategorised + modelRules.length,
      /* A stable sort, so two used equally often stay in the order they were last used. */
      usual: [...used].sort((a, b) => b[1] - a[1]).map(([id]) => id),
      groups: rows.map(({ groupCount: _n, ...g }) => g),
      groupCount: rows[0]?.groupCount ?? 0,
      rowCount: counts.uncategorised,
    };
  },
});

export type SettleReviewGroupInput = {
  merchantKey: string;
  currency: string;
  categoryId: string;
  /** Also create a reader Rule, so later imports from this merchant are filed. */
  future: boolean;
};

export type SettledReviewGroup = {
  /** How many Transactions left the queue. */
  filed: number;
  /** The Rule made, or null for "just these". */
  ruleId: number | null;
  message: string;
};

export const settleReviewGroup = defineOperation<SettleReviewGroupInput, SettledReviewGroup>({
  name: "settleReviewGroup",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (i) => `review-group:${i.merchantKey}`,
  changed: (out) => out.filed > 0,
  run: async (ctx, input) => {
    const { scope } = ctx;
    /* THE KEY IS USED AS IT CAME: it was produced by the queue's SQL
       (`lower(trim(...))`), and re-lowering it here in JavaScript is Unicode
       where SQLite's `lower()` is ASCII-only, so a merchant with a non-ASCII
       capital would stop matching its own group. Only blank is refused. */
    const key = input.merchantKey;
    if (!key.trim()) throw new OperationRefused("Name the merchant to settle.");
    if (!(await scope.store.categories.find(input.categoryId))) throw new OperationRefused("No such category.");
    const ids = await scope.store.reports.reviewGroupTransactionIds(key, input.currency);
    if (ids.length === 0) throw new OperationNotFound("That group is not in the queue any more.");

    if (!input.future) {
      for (const id of ids) {
        await scope.store.transactions.reclassify(id, { categoryId: input.categoryId, manualCategory: true });
      }
      return {
        filed: ids.length, ruleId: null,
        message: `Filed ${plural(ids.length, "transaction")}.`,
      };
    }

    /* A merchant that reads as a /regex/ would be compiled as one and match
       something else; the queue's key is a name, so refuse rather than guess. */
    if (key.startsWith("/") && key.lastIndexOf("/") > 0) {
      throw new OperationRefused("That merchant looks like a pattern; file these by hand and write the Rule on Rules.");
    }
    const saved = await createRule(ctx, {
      pattern: key, categoryId: input.categoryId, priority: READER_RULE_PRIORITY, marksInternal: false,
      matchField: "description", author: "reader",
    });
    /* WHAT THE RULE FILED, ACROSS EVERY CURRENCY. The group is one currency but
       the Rule matches the merchant in all of them, so counting the group's rows
       that left the queue under-reports whenever the merchant has charges in
       another currency. The rows carry the Rule's id: count those. */
    const filed = await scope.store.reports.transactionsByRule(saved.rule.id);
    return {
      filed, ruleId: saved.rule.id,
      message: `Rule added, ${plural(filed, "transaction")} filed.`,
    };
  },
});
