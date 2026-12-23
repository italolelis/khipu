/* ---------------------------------------------------------------------------
   TRANSACTIONS, AS A SERVICE: THE LIST, AND THE CURSOR PATTERN EVERY LATER LIST
   COPIES (khipu-private#243).

   `listTransactions` IS THE ONE READ BEHIND BOTH CALLERS. The /transactions page
   asks it for page N of M; `GET /transactions` asks it for the page after a
   cursor. They differ only in how the window is named — a page number against
   an opaque cursor — and read ONE SQL file with ONE clause, so the header's
   count, the footer's totals and the rows cannot describe different sets
   (AGENTS.md § A paginated table). The mechanism itself — keyset on (date, id),
   the peek row, the cursor tied to its filter — is `lib/pagination/cursor.ts`,
   and a later list endpoint adds a keyset to its own SQL and calls the same
   four helpers.

   THE CURSOR IS DECODED HERE, NOT IN THE HANDLER, because it is only meaningful
   with the filter it was issued for, and the filter is this Operation's input.
   A bad one throws `InvalidCursor`, which the API handler turns into a Problem
   naming `query.cursor`; the screen never has one.

   `getTransactionsContext` IS WHAT THE PAGE USED TO READ AROUND THE LIST for its
   chrome — categories, accounts, which rows are split, the span the hero names,
   whether AI is connected. It moved here so the page is a plain adapter of this
   Service (`import-graph.test.ts`), and it is one read Operation rather than
   five because the page needs all five or none.
--------------------------------------------------------------------------- */
import { listCategories, upsertCategoryByName } from "@/lib/categories";
import {
  findOwnNameLegs, findTransfers, netTransfers, type OwnNameLeg, type TransferReport,
} from "@/lib/transfers";
import { rebuildInternalFlagsOf, type InternalFlagUpgrade } from "@/lib/internal-upgrade";
import { checkPattern } from "@/lib/rules";
import { DESCRIPTION_MAX_CHARS, MAX_SPLIT_PARTS, NOTE_MAX_CHARS } from "@/lib/input-bounds";
import { refile } from "@/lib/refile";
import { getSplits, setSplits, SplitError } from "@/db/allocations";
import {
  clampLimit, decodeCursor, encodeCursor, fingerprint, InvalidCursor,
} from "@/lib/pagination/cursor";
import { parseAccountKind } from "@/lib/schema";
import { hasCredentials } from "@/lib/sources/credentials";
import { institutionLabel } from "@/lib/sources/registry";
import { accountLabel } from "@/lib/transactions/account-label";
import {
  parseFilter, queryTransactions, type CurrencyTotal, type TransactionFilter, type TransactionRow,
} from "@/lib/transactions/query";
import type { Transaction, TransactionAfter } from "@/domain/store";
import { plural } from "@/lib/format";
import { round2 } from "@/lib/utils";
import { taxYearOf } from "@/lib/tax/pack";
import { today } from "@/lib/clock";
import { workPackFor } from "./work-expenses";
import { assertMay, defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export { InvalidCursor };
/** Reading a URL's query string into a filter; the page does it, the API validates by spec instead. */
export const parseTransactionFilter = parseFilter;
export type { TransactionRow, CurrencyTotal, TransactionFilter };

/* ---------------------------------- the list ------------------------------- */

export type TransactionsInput = {
  /** What to match. Everything optional; absent means "do not filter on this". */
  filter: Partial<Omit<TransactionFilter, "page" | "pageSize">>;
  /** Rows to return. Clamped to `1..MAX_LIMIT`; absent is `DEFAULT_LIMIT`. */
  limit?: number;
  /** Resume after this position. Opaque; issued by a previous call with the same filter. */
  cursor?: string;
  /** Zero-based page number, for the screen. Ignored when `cursor` is given. */
  page?: number;
};

export type TransactionsList = {
  rows: TransactionRow[];
  /** Over the whole filtered set, never the page. */
  total: number;
  /** Per currency, over the same set. Never summed across currencies. */
  totals: CurrencyTotal[];
  /** The cursor for the page after this one; null on the last. */
  next: string | null;
  /** The screen's tab counts, which ignore every filter but the view. */
  counts: { all: number; uncategorised: number; internal: number };
  page: number;
  pageCount: number;
  pageSize: number;
};

const isAfter = (raw: unknown): TransactionAfter | null => {
  const r = raw as { date?: unknown; id?: unknown } | null;
  return r && typeof r === "object" && typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date)
    && typeof r.id === "number" && Number.isInteger(r.id)
    ? { date: r.date, id: r.id } : null;
};

export const listTransactions = defineOperation({
  name: "listTransactions",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: TransactionsInput): Promise<TransactionsList> => {
    const limit = clampLimit(input.limit);
    const f = input.filter;
    const filter: TransactionFilter = {
      view: f.view ?? "all", q: f.q, categoryId: f.categoryId, accountId: f.accountId,
      from: f.from, to: f.to, direction: f.direction, kind: f.kind, bucket: f.bucket,
      page: input.page ?? 0, pageSize: limit,
    };
    /* The fingerprint covers exactly the fields that select rows, so paging
       fields never invalidate a cursor and every filter does. */
    const print = fingerprint({
      view: filter.view, q: filter.q, categoryId: filter.categoryId, accountId: filter.accountId,
      from: filter.from, to: filter.to, direction: filter.direction, kind: filter.kind, bucket: filter.bucket,
    });
    const after = input.cursor === undefined ? null : decodeCursor(input.cursor, print, isAfter);

    const out = await queryTransactions(ctx.scope, filter, limit, after);
    return {
      rows: out.rows, total: out.total, totals: out.totals, counts: out.counts,
      page: out.page, pageCount: out.pageCount, pageSize: out.pageSize,
      next: out.next ? encodeCursor(out.next, print) : null,
    };
  },
});

/* ------------------------------- the page's chrome ------------------------- */

export type TransactionsContext = {
  categories: Array<{ id: string; name: string; bucket: string; parentId: string | null }>;
  accounts: Array<{
    id: string; name: string; currency: string; kind: ReturnType<typeof parseAccountKind>;
    institution: string; synced: boolean;
    /** How a row names this account: the institution with the name, "Wise EUR" (khipu-private#107). */
    label: string;
  }>;
  /** Parts per split transaction; an absent key means "not split". */
  splitParts: Array<[number, number]>;
  span: { first: string | null; last: string | null };
  aiConnected: boolean;
  /**
   * The item kinds each ASKED-FOR Tax year's pack declares, for the drawer's Work expense picker (#62), keyed by year.
   * A purchase is judged by the pack of ITS OWN year, so the open year's pack cannot stand for it: a reader who moved
   * country has an open year with no pack and German years behind it, and reading only the open year offered no kind
   * for any of those purchases. A year with no pack that declares any (no residence, a country with no work expenses)
   * has an EMPTY list: the drawer then offers no way to mark one, rather than a free-text box that would accept a
   * kind the pack cannot compute.
   */
  workItemKinds: Record<number, Array<{ key: string; label: string; hint: string }>>;
};

/** One Tax year's work item kinds, or none when its pack declares none. */
async function workKindsOf(scope: Ctx["scope"], year: number): Promise<TransactionsContext["workItemKinds"][number]> {
  try {
    const { kinds } = await workPackFor(scope, year);
    return kinds.map((k) => ({ key: k.key, label: k.label, hint: k.hint }));
  } catch (e) {
    if (e instanceof OperationRefused || e instanceof OperationNotFound) return [];
    throw e;
  }
}

export const getTransactionsContext = defineOperation({
  name: "getTransactionsContext",
  permission: "khipu.transactions.read",
  kind: "read",
  /** `years`: the Tax years of the purchases on screen, whose packs the Work expense picker needs. */
  run: async (ctx: Ctx, input: { years?: number[] } | undefined): Promise<TransactionsContext> => {
    const years = [...new Set(input?.years ?? [])].filter((y) => Number.isInteger(y));
    const { scope } = ctx;
    const cats = [...await listCategories(scope)].sort((a, b) => a.name.localeCompare(b.name));
    const accountRows = await scope.store.accounts.list();
    const split = await scope.store.reports.transactionSplitCounts();
    return {
      categories: cats.map((c) => ({ id: c.id, name: c.name, bucket: c.bucket, parentId: c.parentId })),
      accounts: accountRows.map((a) => ({
        id: a.id, name: a.name, currency: a.currency,
        kind: parseAccountKind(a.kind, a.name),
        institution: institutionLabel(a.institution),
        label: accountLabel(institutionLabel(a.institution), a.name),
        /* `synced` is what warns about the double-count: a source key this app
           did not mint means an importer sits behind the account. */
        synced: Boolean(a.sourceKey && !a.sourceKey.startsWith("manual-")),
      })),
      splitParts: split.map((r) => [r.transactionId, r.parts]),
      span: await scope.store.reports.transactionSpan(),
      aiConnected: await hasCredentials(scope, "openrouter"),
      workItemKinds: Object.fromEntries(await Promise.all(years.map(async (y) => [y, await workKindsOf(scope, y)] as const))),
    };
  },
});

/* ===========================================================================
   THE WRITES (khipu-private#244). Each is the body of an action that used to live in
   `app/transactions/actions.ts` or `app/actions.ts`, with its refusals thrown
   rather than returned (see `operation.ts`) and the row handed back FROM INSIDE
   the write's transaction, so a dry run answers with the row the real call would
   have made.

   ONE `updateTransaction` BEHIND THREE CALLERS. `categorise`, `setCategory` and
   `markInternal` in the screen, and `PATCH /transactions/{id}` in the API, all
   reach it. It takes a merge patch (absent = leave, `null` = clear) because the
   wire's is one and a request that sets a category AND marks a row internal must
   be one transaction, one audit row; two Operations would be two of each, and a
   dry run of the pair would not be one preview.

   WHO CATEGORISED A ROW IS THE AUDIT ROW's `actorId` (ADR-0011): `api_audit`
   already records the token's id for every write, so a categorisation or a Rule
   made by a token is traceable to it without a column on `transactions` or
   `rules`. A column would be a second copy that a later edit by a person must
   remember to clear; the audit trail is append-only and answers the question
   revoking a token asks, "what did it do".
=========================================================================== */

/** The row as the list shows it: the stored fields and the Work expense marker, which is read, never assumed absent. */
const toRow = (t: Transaction, workExpenseYear: number | null): TransactionRow => ({
  id: t.id, date: t.date, amount: t.amount, currency: t.currency, description: t.description,
  counterparty: t.counterparty, categoryId: t.categoryId, accountId: t.accountId,
  isInternal: t.isInternal, manualCategory: t.manualCategory, isManual: t.isManual,
  note: t.note, subscriptionId: t.subscriptionId, country: t.country,
  originalAmount: t.originalAmount, originalCurrency: t.originalCurrency, workExpenseYear,
});

const markerOf = async (ctx: Ctx, id: number): Promise<number | null> =>
  (await ctx.scope.store.workExpenses.confirmedAmong([id]))[0]?.year ?? null;

async function rowOf(ctx: Ctx, id: number): Promise<TransactionRow> {
  const t = await ctx.scope.store.transactions.find(id);
  if (!t) throw new Error(`Transaction ${id} vanished inside its own transaction.`);
  return toRow(t, await markerOf(ctx, id));
}

export type TransactionPatch = { categoryId?: string | null; isInternal?: boolean };

/** Set or clear the category and/or the internal flag. A hand edit: rules never overwrite it. */
export const updateTransaction = defineOperation<
  { id: number; patch: TransactionPatch },
  { changed: boolean; message: string; transaction: TransactionRow }
>({
  name: "updateTransaction",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (i) => `transaction:${i.id}`,
  changed: (out) => out.changed,
  run: async (ctx, { id, patch }) => {
    const { scope } = ctx;
    const row = await scope.store.transactions.find(id);
    if (!row) throw new OperationNotFound("No such transaction.");
    if (patch.categoryId === undefined && patch.isInternal === undefined) {
      return { changed: false, message: "", transaction: toRow(row, await markerOf(ctx, id)) };
    }
    if (patch.categoryId && !(await scope.store.categories.find(patch.categoryId))) {
      throw new OperationRefused("No such category.");
    }
    await scope.store.transactions.reclassify(id, {
      ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
      /* A HAND-SET FLAG SAYS SO (`manual`), which is what the importer's conflict
         clause protects. Unmarking passes no reason, and `reclassify` clears it. */
      ...(patch.isInternal !== undefined ? {
        isInternal: patch.isInternal,
        ...(patch.isInternal ? { internalReason: "manual" as const } : {}),
      } : {}),
      manualCategory: true,
    });
    const message = patch.isInternal === undefined ? "Saved."
      : patch.isInternal ? "Marked internal." : "Unmarked.";
    return { changed: true, message, transaction: await rowOf(ctx, id) };
  },
});

/* ---------------------------------- splits --------------------------------- */

export type SplitPart = { categoryId: string | null; amount: number; note: string | null };

/** What a transaction is divided into; empty when it is not split. */
export const getTransactionSplits = defineOperation({
  name: "getTransactionSplits",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<SplitPart[]> => {
    if (!(await ctx.scope.store.transactions.find(input.id))) throw new OperationNotFound("No such transaction.");
    return (await getSplits(ctx.scope, input.id)).map((x) => ({
      categoryId: x.categoryId, amount: x.amount, note: x.note,
    }));
  },
});

/**
 * Replace the parts, or clear them with an empty list. `setSplits` refuses a set
 * that does not add up to the parent, and says by how much.
 */
export const replaceTransactionSplits = defineOperation<
  { id: number; parts: Array<{ categoryId: string | null; amount: number; note?: string | null }> },
  { parts: SplitPart[]; message: string }
>({
  name: "replaceTransactionSplits",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (i) => `transaction:${i.id}`,
  run: async (ctx, { id, parts }) => {
    /* FIRST, BEFORE A READ PER PART. The server action that calls this takes the
       whole parts list from the browser, so only the request body bounded it: a few
       hundred thousand parts made one category lookup each and then one synchronous
       insert each on the one event loop. The REST schema's `maxItems` never saw it. */
    if (parts.length > MAX_SPLIT_PARTS) {
      throw new OperationRefused(`A transaction can be split into at most ${MAX_SPLIT_PARTS} parts.`);
    }
    if (parts.some((p) => (p.note?.length ?? 0) > NOTE_MAX_CHARS)) {
      throw new OperationRefused(`A part's note is at most ${NOTE_MAX_CHARS} characters.`);
    }
    if (!(await ctx.scope.store.transactions.find(id))) throw new OperationNotFound("No such transaction.");
    for (const p of parts) {
      if (p.categoryId && !(await ctx.scope.store.categories.find(p.categoryId))) {
        throw new OperationRefused("No such category.");
      }
    }
    try {
      await setSplits(ctx.scope, id, parts);
    } catch (e) {
      if (e instanceof SplitError) throw new OperationRefused(e.message);
      throw e;
    }
    return {
      parts: (await getSplits(ctx.scope, id)).map((x) => ({
        categoryId: x.categoryId, amount: x.amount, note: x.note,
      })),
      message: parts.length ? `Split into ${parts.length} parts.` : "Split removed.",
    };
  },
});

/* ------------------------- manual transactions ----------------------------- */

export type NewManualTransaction = {
  accountId: string;
  date: string;
  /** Signed. Negative is money out, as on every imported row. */
  amount: number;
  description: string;
  counterparty?: string | null;
  categoryId?: string | null;
  note?: string | null;
};

/**
 * A transaction typed in by hand. The external id is `manual:` plus a random
 * uuid so it can never collide with one a source later invents, and a manual row
 * is findable with a LIKE. Against a SYNCED account the caller is warned in the
 * message rather than blocked: cash that never reaches a statement is legitimate,
 * and a row the bank later also sends would otherwise be counted twice unseen.
 */
export const createManualTransaction = defineOperation<
  NewManualTransaction, { transaction: TransactionRow; message: string }
>({
  name: "createManualTransaction",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (_i, out) => `transaction:${out.transaction.id}`,
  run: async (ctx, input) => {
    const { scope } = ctx;
    const date = input.date?.trim() ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
      throw new OperationRefused("Give a date as YYYY-MM-DD.");
    }
    const description = input.description?.trim() ?? "";
    if (!description) throw new OperationRefused("Give it a description.");
    /* The REST schema caps these (`TransactionCreate`), and the server action skips
       that validator, so the Operation is where the limit holds for every caller. */
    if (description.length > DESCRIPTION_MAX_CHARS) {
      throw new OperationRefused(`The description is at most ${DESCRIPTION_MAX_CHARS} characters.`);
    }
    if ((input.counterparty?.trim().length ?? 0) > DESCRIPTION_MAX_CHARS) {
      throw new OperationRefused(`The counterparty is at most ${DESCRIPTION_MAX_CHARS} characters.`);
    }
    if ((input.note?.trim().length ?? 0) > NOTE_MAX_CHARS) {
      throw new OperationRefused(`The note is at most ${NOTE_MAX_CHARS} characters.`);
    }
    if (!Number.isFinite(input.amount) || Math.round(input.amount * 100) === 0) {
      throw new OperationRefused("Give it a non-zero amount.");
    }
    /* The currency comes from the account: one sent by the client could report
       euros as dollars. */
    const account = await scope.store.accounts.find(input.accountId);
    if (!account) throw new OperationNotFound("No such account.");
    const categoryId = input.categoryId || null;
    if (categoryId && !(await scope.store.categories.find(categoryId))) {
      throw new OperationRefused("No such category.");
    }
    const created = await scope.store.transactions.create({
      accountId: account.id, date, amount: input.amount, currency: account.currency, description,
      counterparty: input.counterparty?.trim() || null,
      externalId: `manual:${crypto.randomUUID()}`,
      categoryId,
      manualCategory: Boolean(categoryId),
      isManual: true,
      note: input.note?.trim() || null,
    });
    const synced = Boolean(account.sourceKey && !account.sourceKey.startsWith("manual-"));
    return {
      transaction: await rowOf(ctx, created.id),
      message: synced
        ? `Added to ${account.name}. That account also syncs — if this payment later ` +
          `imports from the bank, you will have it twice.`
        : `Added to ${account.name}.`,
    };
  },
});

/** Delete a hand-entered row. An imported one is the source's, and would only come back. */
export const deleteManualTransaction = defineOperation<{ id: number }, { message: string }>({
  name: "deleteManualTransaction",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (i) => `transaction:${i.id}`,
  run: async (ctx, { id }) => {
    const row = await ctx.scope.store.transactions.find(id);
    if (!row) throw new OperationNotFound("No such transaction.");
    if (!row.isManual) {
      throw new OperationRefused(
        "That row came from a source. Deleting it here would only bring it back on the " +
        "next sync — mark it internal instead if it should not count.",
      );
    }
    await ctx.scope.store.transactions.remove(id);
    return { message: "Deleted." };
  },
});

/* ---------------------------------- rules ---------------------------------- */

/**
 * One decision becomes a deterministic Rule, applied to history at once.
 *
 * The category is an existing id, or a name found-or-created —
 * `upsertCategoryByName` never rewrites an existing category's bucket. The
 * pattern is given, or taken from the transaction: its counterparty when it has
 * one, which is where the merchant is for a bunq or ING row, else its description.
 */
export const createRuleFromTransaction = defineOperation<
  { transactionId?: number; pattern?: string; categoryId?: string; categoryName?: string; bucket?: string },
  { id: number; pattern: string; categoryId: string; recategorised: number; message: string }
>({
  name: "createRuleFromTransaction",
  permission: "khipu.rules.write",
  kind: "write",
  target: (_i, out) => `rule:${out.id}`,
  run: async (ctx, input) => {
    const { scope } = ctx;
    let pattern = input.pattern?.trim() ?? "";
    if (input.transactionId !== undefined) {
      const t = await scope.store.transactions.find(input.transactionId);
      if (!t) throw new OperationNotFound("No such transaction.");
      if (!pattern) pattern = t.counterparty?.trim() || t.description.trim();
    }
    if (!pattern) throw new OperationRefused("Pattern and category are required.");
    const verdict = checkPattern(pattern);
    if (!verdict.ok) throw new OperationRefused(verdict.reason);

    let categoryId: string;
    if (input.categoryId) {
      if (!(await scope.store.categories.find(input.categoryId))) throw new OperationRefused("No such category.");
      categoryId = input.categoryId;
    } else if (input.categoryName?.trim()) {
      /* Found, never rewritten: naming an existing category here once rewrote its bucket. */
      try {
        categoryId = (await upsertCategoryByName(scope, input.categoryName, input.bucket ?? "variable")).id;
      } catch (e) {
        throw new OperationRefused(e instanceof Error ? e.message : "The category could not be created.");
      }
    } else {
      throw new OperationRefused("Pattern and category are required.");
    }

    const rule = await scope.store.rules.create({
      pattern, categoryId, matchField: "description", priority: 50,
    });
    const recategorised = await refile(scope);
    return {
      id: rule.id, pattern, categoryId, recategorised,
      message: `Rule added · ${plural(recategorised, "transaction")} recategorised.`,
    };
  },
});

/* ===========================================================================
   THE TRANSACTION DRAWER (khipu-private#419). A row's details open in a drawer, which says how
   the row is filed and WHY (`getTransactionFiling`), and offers three ways to
   change the Category (`applyTransactionCategory`):

     one       just this row, by hand (what `updateTransaction` already did)
     merchant  every row of this merchant FILED THE SAME WAY, by hand. "The same
               way" is the same current Category, so a row the reader put
               somewhere else on purpose is not swept up by a correction to its
               neighbours.
     future    a reader Rule on the merchant, reapplied: these and later ones.

   THE PREVIEW IS THE WRITE. What a change does to totals is not estimated in the
   browser: the screen calls this same Operation with `dryRun`, and the delta
   below is measured INSIDE the write's transaction, before and after, over every
   row. A Rule can move rows the reader never saw (drift), and only a measurement
   after the real sweep can say so; a dry run rolls it all back, Rule included.

   "TOTALS" HERE ARE the signed sum of non-internal rows per Bucket and currency.
   Internal rows are not spending (the Bucket split everywhere else leaves them
   out), so moving one changes no total; and a currency is never summed into
   another. A Bucket whose sum did not change is left out, so an empty delta
   means "no figure moves".
=========================================================================== */

/** One Bucket's total in one currency, before the change and after it. `uncategorised` is its own Bucket. */
export type TotalsDelta = Array<{ bucket: string; currency: string; before: number; after: number }>;

export type CategoryApplyTo = "one" | "merchant" | "future";
export const CATEGORY_APPLY_TO: readonly CategoryApplyTo[] = ["one", "merchant", "future"];

/** Who filed a row: the reader's hand, a Rule (whose author the drawer names), or nobody. */
export type TransactionFiling = {
  id: number;
  /** The merchant as the drawer and the bulk choices read it: counterparty, else description. */
  merchant: string;
  /**
   * "unknown" is a row that HAS a Category but no hand flag and no live Rule to
   * explain it (the Rule that filed it was deleted, or an import set it). Saying
   * "hand" there would be a provenance nobody established.
   */
  filedBy: "hand" | "rule" | "internal" | "unfiled" | "unknown";
  rule: { id: number; pattern: string; author: string; confirmed: boolean } | null;
  /** Rows of this merchant filed under the same Category as this one, this one included. */
  merchantMatches: number;
};

/**
 * Counterparty when there is one (where the merchant sits on a bunq or ING row),
 * else description: the text a "future" Rule's pattern is made from. WHICH ROWS
 * COUNT AS THE SAME MERCHANT IS NOT DECIDED HERE: it is
 * `reports.merchantTransactionIds`, the SQL expression Review groups by, so the
 * drawer and the queue cannot name different rows (a JS `toLowerCase` is Unicode
 * where SQLite's `lower()` is ASCII, and they used to disagree).
 */
const merchantOf = (t: Pick<Transaction, "counterparty" | "description">) =>
  (t.counterparty?.trim() || t.description.trim());

export const getTransactionFiling = defineOperation({
  name: "getTransactionFiling",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<TransactionFiling> => {
    const { scope } = ctx;
    const t = await scope.store.transactions.find(input.id);
    if (!t) throw new OperationNotFound("No such transaction.");
    const merchant = merchantOf(t);
    const rule = !t.manualCategory && t.ruleId ? await scope.store.rules.find(t.ruleId) : undefined;
    const filedBy: TransactionFiling["filedBy"] = t.isInternal ? "internal"
      : t.manualCategory ? "hand" : rule ? "rule" : t.categoryId ? "unknown" : "unfiled";
    return {
      id: t.id, merchant, filedBy,
      rule: rule ? { id: rule.id, pattern: rule.pattern, author: rule.author, confirmed: rule.confirmed } : null,
      merchantMatches: (await scope.store.reports.merchantTransactionIds(t.id)).length,
    };
  },
});

/** The signed sum of non-internal rows per (Bucket, currency), summed by the database. */
async function bucketTotals(ctx: Ctx): Promise<Map<string, { bucket: string; currency: string; sum: number }>> {
  const out = new Map<string, { bucket: string; currency: string; sum: number }>();
  for (const r of await ctx.scope.store.reports.bucketTotals()) {
    out.set(`${r.bucket}\u0000${r.currency}`, { bucket: r.bucket, currency: r.currency, sum: r.sum });
  }
  return out;
}

export const applyTransactionCategory = defineOperation<
  { id: number; categoryId: string | null; applyTo: CategoryApplyTo },
  { changed: boolean; message: string; applyTo: CategoryApplyTo; ids: number[]; ruleId: number | null; delta: TotalsDelta }
>({
  name: "applyTransactionCategory",
  permission: "khipu.transactions.write",
  kind: "write",
  target: (i) => `transaction:${i.id}`,
  changed: (out) => out.changed,
  run: async (ctx, { id, categoryId, applyTo }) => {
    const { scope } = ctx;
    if (!CATEGORY_APPLY_TO.includes(applyTo)) throw new OperationRefused("applyTo must be one, merchant or future.");
    const row = await scope.store.transactions.find(id);
    if (!row) throw new OperationNotFound("No such transaction.");
    if (categoryId && !(await scope.store.categories.find(categoryId))) throw new OperationRefused("No such category.");
    if (applyTo === "future" && !categoryId) {
      throw new OperationRefused("A Rule files under a Category; pick one, or use just this one to clear it.");
    }
    /* A Rule is a write a token must also be allowed to make: this Operation is
       gated on transactions.write, and "future" is the only choice that reaches rules. */
    if (applyTo === "future") assertMay(ctx, "applyTransactionCategory", "khipu.rules.write");

    const before = await bucketTotals(ctx);
    const merchant = merchantOf(row);
    let ids: number[] = [id];
    let ruleId: number | null = null;

    if (applyTo === "merchant") {
      ids = await scope.store.reports.merchantTransactionIds(id);
    }

    if (applyTo === "future") {
      const verdict = checkPattern(merchant);
      if (!verdict.ok) throw new OperationRefused(verdict.reason);
      const existing = (await scope.store.rules.list()).find((r) =>
        r.pattern === merchant && r.categoryId === categoryId && r.author === "reader" && !r.marksInternal);
      const rule = existing ?? await scope.store.rules.create({
        pattern: merchant, categoryId, matchField: "description", priority: 50, author: "reader", confirmed: true,
      });
      ruleId = rule.id;
      /* The row the reader opened is filed BY THE RULE, not by hand: a hand-set
         row is skipped by every sweep, so leaving the flag would make "these and
         future ones" quietly exclude the one row that started it. */
      await scope.store.transactions.reclassify(id, { manualCategory: false });
      await refile(scope);
      const after = await scope.store.transactions.find(id);
      if (after && after.categoryId !== categoryId) {
        throw new OperationRefused("An earlier Rule files this row elsewhere; edit that Rule instead.");
      }
      ids = [id];
    } else {
      for (const i of ids) await scope.store.transactions.reclassify(i, { categoryId, manualCategory: true });
    }

    const afterTotals = await bucketTotals(ctx);
    const delta: TotalsDelta = [];
    for (const key of new Set([...before.keys(), ...afterTotals.keys()])) {
      const b = before.get(key), a = afterTotals.get(key);
      const [bucket, currency] = key.split("\u0000") as [string, string];
      const bs = round2(b?.sum ?? 0), as = round2(a?.sum ?? 0);
      if (bs !== as) delta.push({ bucket, currency, before: bs, after: as });
    }
    delta.sort((x, y) => x.bucket.localeCompare(y.bucket) || x.currency.localeCompare(y.currency));

    const n = ids.length;
    const message = applyTo === "future"
      ? `Rule added for ${merchant}.`
      : n === 1 ? "Saved." : `${plural(n, "transaction")} saved.`;
    return { changed: true, message, applyTo, ids, ruleId, delta };
  },
});

/* ------------------------- transfer netting (command line) ------------------ */

/**
 * The one-off upgrade for rows that predate `internal_reason` (ADR-0026): attribute
 * every internal flag it can prove, clear the rest, rebuild netting and re-run the
 * rules. Counts only. Run by `scripts/rebuild-internal-flags.ts` as SYSTEM; no screen
 * and no token calls it (a token has no use for a migration), so it is not in the spec.
 */
export const rebuildInternalFlags = defineOperation({
  name: "rebuildInternalFlags",
  permission: "khipu.transactions.write",
  kind: "write",
  target: () => "transfers",
  changed: (out: InternalFlagUpgrade) =>
    out.attributed + out.cleared + out.renetted + out.recategorised > 0,
  run: (ctx: Ctx, _input: void): Promise<InternalFlagUpgrade> => rebuildInternalFlagsOf(ctx.scope),
});

export type TransferReview = {
  report: TransferReport;
  /** Hand-flagged internal outflows that no inflow corroborates: the money may have LEFT. */
  orphans: Array<{ date: string; amount: number; who: string; account: string }>;
  /**
   * Legs whose counterparty is the owner's own name and that no pair above takes:
   * money moved to or from an account Khipu does not hold. Flagged `own_name` by
   * netting. A DECLARED GAP, which is why they are listed apart from `orphans`.
   */
  ownName: OwnNameLeg[];
};

/**
 * What netting WOULD do, and the rows it would not touch but a person should see.
 * Read whole and filtered here rather than as a repository method: the predicate
 * (hand-flagged, no peer, negative) has exactly one caller. A flag set by hand
 * is never auto-corrected, because it was a deliberate human act.
 *
 * AN `own_name` ROW IS NOT AN ORPHAN. It is internal with no peer too, but it was
 * flagged because its counterparty is the owner, and what it says is "this went to
 * or came from an account Khipu does not hold" — a gap the screens name, not money
 * that is gone. It is returned beside the orphans as `ownName`.
 */
export const reviewTransfers = defineOperation({
  name: "reviewTransfers",
  permission: "khipu.transactions.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<TransferReview> => {
    const report = await findTransfers(ctx.scope);
    const names = new Map((await ctx.scope.store.accounts.list()).map((a) => [a.id, a.name]));
    const orphans = (await ctx.scope.store.transactions.list())
      .filter((t) => t.isInternal && t.manualCategory && t.transferPeerAccountId === null && t.amount < 0
        && t.internalReason !== "own_name")
      .sort((a, b) => a.amount - b.amount)
      .map((t) => ({
        date: t.date, amount: t.amount, who: t.counterparty ?? t.description,
        account: names.get(t.accountId) ?? "?",
      }));
    const paired = new Set(report.netted.flatMap((p) => [p.outId, p.inId]));
    return { report, orphans, ownName: await findOwnNameLegs(ctx.scope, paired) };
  },
});

/**
 * Rebuild the transfer flags (ADR-0029): apply the corroborated pairs and the own-name
 * legs, and clear the `netting`/`own_name` flags nothing derives any more. Idempotent,
 * and a manual category or an author's flag always outranks it.
 */
export const applyTransferNetting = defineOperation({
  name: "applyTransferNetting",
  permission: "khipu.transactions.write",
  kind: "write",
  target: () => "transfers",
  changed: (out: { written: number }) => out.written > 0,
  run: async (
    ctx: Ctx, _input: void,
  ): Promise<{ changed: number; ownName: number; cleared: number; written: number; internalNow: number }> => {
    const r = await netTransfers(ctx.scope);
    // Prove it landed, rather than trusting the return value.
    const internalNow = (await ctx.scope.store.transactions.list()).filter((t) => t.isInternal).length;
    return { changed: r.changed, ownName: r.ownName, cleared: r.cleared, written: r.written, internalNow };
  },
});
