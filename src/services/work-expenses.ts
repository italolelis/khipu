/* ---------------------------------------------------------------------------
   WORK EXPENSES, AS A SERVICE (#58, spec #55, ADR-0037, ADR-0031).

   A WORK EXPENSE IS A TRANSACTION THE READER CONFIRMED THEY SPENT FOR THEIR JOB,
   with the share that was for work and an item kind. This ticket is the record and
   the reader's own path to it: mark by hand, list a Tax year's, undo. A model's
   proposals live in the same table for the tickets that write them, and nothing
   here lets one count: only `confirmed` is a Work expense.

   NEVER BOTH A WORK EXPENSE AND A CLAIMED TRANSACTION. A Property's Claimed
   transaction leaves spending because something else already accounts for that
   euro; a Work expense STAYS in spending because it was consumed, and declaring one
   purchase on two forms is the double count this exists to prevent. The refusal
   runs in both directions and each direction lives where its write is: this module
   refuses to mark a claimed Transaction, and `lib/property/index.ts` refuses to
   claim a marked one (`refuseWorkExpense`), at all three ways a Property claims.

   THE WORK SHARE IS REQUIRED AND HAS NO DEFAULT (AGENTS.md: never show a number you
   cannot defend). A share left to a default would assume everything was for work,
   and it is the one input the reader alone can state. It is a fraction in (0, 1].

   NO FIGURE IS COMPUTED OR STORED. The German pack turns a Work expense into a Form
   input from the Transaction on every read (a later ticket); what is held is the
   reader's word, never a deduction.
--------------------------------------------------------------------------- */

import { taxYearOf } from "@/lib/tax/pack";
import {
  clampLimit, decodeCursor, encodeCursor, fingerprint, InvalidCursor, peek, windowOf,
} from "@/lib/pagination/cursor";
import type { WorkExpenseRow, WorkExpenseState } from "@/domain/work-expenses";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

/** Re-exported so an adapter can name a refused cursor without reaching around the Service. */
export { InvalidCursor };

/** One Work expense as a caller sees it: the reader's word beside the Transaction it is about. */
export type WorkExpenseView = {
  transactionId: number;
  /** The Tax year of the Transaction's date. */
  year: number;
  state: WorkExpenseState;
  itemKind: string | null;
  /** A fraction in (0, 1]. */
  workShare: number | null;
  /** The reader's override of the pack's useful life, in whole years; null when the pack decides. */
  usefulLifeYears: number | null;
  /** Who authored the proposal this came from; `READER` when nothing proposed it. */
  author: "READER" | "MODEL";
  date: string;
  description: string;
  counterparty: string | null;
  /** Signed as the Transaction holds it: a purchase is negative. */
  amount: number;
  currency: string;
};

const viewOf = (r: WorkExpenseRow): WorkExpenseView => ({
  transactionId: r.transactionId, year: r.year, state: r.state, itemKind: r.itemKind, workShare: r.workShare,
  usefulLifeYears: r.usefulLifeYears, author: r.author, date: r.date, description: r.description,
  counterparty: r.counterparty, amount: r.amount, currency: r.currency,
});

/** An item kind is a key the pack declares; its list arrives with the German pack, so only its shape is held here. */
const ITEM_KIND_MAX = 64;

export type WorkExpenseInput = {
  transactionId: number;
  itemKind: string;
  /** A fraction in (0, 1]. Required: there is no default. */
  workShare: number;
};

function checked(input: WorkExpenseInput): { itemKind: string; workShare: number } {
  const { itemKind, workShare } = input;
  if (typeof itemKind !== "string" || !itemKind.trim()) {
    throw new OperationRefused("Say what kind of item it is.");
  }
  if (itemKind.trim().length > ITEM_KIND_MAX) {
    throw new OperationRefused(`An item kind is at most ${ITEM_KIND_MAX} characters.`);
  }
  /* A NUMBER, NOT A STRING THAT PARSES: a form that sends "0.8" has a bug worth hearing about,
     and `Number("")` is 0, which would read as a deliberate zero. */
  if (typeof workShare !== "number" || !Number.isFinite(workShare) || workShare <= 0 || workShare > 1) {
    throw new OperationRefused(
      "Say what share of it was for work, above 0 and up to 1. Khipu does not assume it was all for work.",
    );
  }
  return { itemKind: itemKind.trim(), workShare };
}

async function viewFor(ctx: Ctx, transactionId: number): Promise<WorkExpenseView> {
  const stored = await ctx.scope.store.workExpenses.find(transactionId);
  const tx = await ctx.scope.store.transactions.find(transactionId);
  if (!stored || !tx) throw new Error(`Work expense ${transactionId} vanished inside its own transaction.`);
  return viewOf({
    ...stored, date: tx.date, description: tx.description, counterparty: tx.counterparty,
    amount: tx.amount, currency: tx.currency,
  });
}

/**
 * Mark a Transaction as a Work expense by hand, stating its item kind and the share that was for work.
 * Refused for a Transaction a Property has claimed, for money coming in, and for one already a Work
 * expense (undo it to change it). A rejected or waiting proposal about the same Transaction is taken
 * over in place: it is one row, and the reader's confirmation is what makes it a Work expense.
 */
export const markWorkExpense = defineOperation<WorkExpenseInput, WorkExpenseView>({
  name: "markWorkExpense",
  permission: "khipu.tax.write",
  kind: "write",
  target: (i) => `work-expense:${i.transactionId}`,
  run: async (ctx, input) => {
    const { itemKind, workShare } = checked(input);
    const { scope } = ctx;
    const tx = await scope.store.transactions.find(input.transactionId);
    if (!tx) throw new OperationNotFound("No such transaction.");
    if (tx.amount >= 0) {
      throw new OperationRefused("That is money coming in, not something you bought, so it cannot be a Work expense.");
    }
    const existing = await scope.store.workExpenses.find(tx.id);
    if (existing?.state === "confirmed") {
      throw new OperationRefused("That Transaction is already a Work expense. Undo it first to change its share or kind.");
    }
    if ((await scope.store.reports.propertyClaimedAmong([tx.id])).length) {
      throw new OperationRefused(
        "A Property has claimed that Transaction, so it cannot also be a Work expense. "
        + "Release it from the Property first if it was for work.",
      );
    }
    await scope.store.workExpenses.save({
      /* A PROPOSAL'S REASONING STAYS WITH THE ROW THE READER CONFIRMED: author and basis say who
         suggested it, and the reader's confirmation is `state`. */
      formLine: existing?.formLine ?? null, basis: existing?.basis ?? null, runId: existing?.runId ?? null,
      author: existing?.author ?? "READER", usefulLifeYears: existing?.usefulLifeYears ?? null,
      transactionId: tx.id, year: taxYearOf(tx.date), state: "confirmed", itemKind, workShare,
      setAt: new Date().toISOString(),
    });
    return viewFor(ctx, tx.id);
  },
});

/**
 * Undo a Work expense. What the reader marked by hand is removed; what a model proposed and the
 * reader then confirmed goes back to REJECTED, so the same purchase is not offered again.
 */
export const undoWorkExpense = defineOperation<{ transactionId: number }, { transactionId: number; message: string }>({
  name: "undoWorkExpense",
  permission: "khipu.tax.write",
  kind: "write",
  target: (i) => `work-expense:${i.transactionId}`,
  run: async (ctx, { transactionId }) => {
    const { scope } = ctx;
    const existing = await scope.store.workExpenses.find(transactionId);
    if (!existing || existing.state !== "confirmed") {
      throw new OperationNotFound("That Transaction is not a Work expense.");
    }
    if (existing.author === "MODEL") {
      await scope.store.workExpenses.save({
        ...existing, state: "rejected", workShare: null, usefulLifeYears: null, setAt: new Date().toISOString(),
      });
    } else {
      await scope.store.workExpenses.remove(transactionId);
    }
    return { transactionId, message: "No longer a Work expense." };
  },
});

/** The most years a useful life can run: the longest an AfA table gives a building is fifty, and no work item is one. */
const USEFUL_LIFE_MAX_YEARS = 50;

/**
 * Set or clear the reader's useful life for one Work expense, in whole years.
 *
 * THE PACK'S LIFE FOR AN ITEM KIND IS ONLY WHAT A SOURCE VERIFIED, and for most kinds none was (the German pack
 * verified the computer kinds only), so an item above the low-value limit has no figure until the reader gives a
 * life: this is how they do, following their adviser where it differs from the pack's table (spec #55 story 23).
 * `null` clears it. It changes the figure the pack derives and nothing stored beside it, and only a confirmed
 * Work expense has one: a waiting or rejected proposal counts for nothing.
 */
export const setWorkExpenseUsefulLife = defineOperation<
  { transactionId: number; usefulLifeYears: number | null }, WorkExpenseView
>({
  name: "setWorkExpenseUsefulLife",
  permission: "khipu.tax.write",
  kind: "write",
  target: (i) => `work-expense:${i.transactionId}`,
  run: async (ctx, { transactionId, usefulLifeYears }) => {
    if (usefulLifeYears !== null
      && (typeof usefulLifeYears !== "number" || !Number.isInteger(usefulLifeYears)
        || usefulLifeYears < 1 || usefulLifeYears > USEFUL_LIFE_MAX_YEARS)) {
      throw new OperationRefused(`A useful life is a whole number of years, from 1 to ${USEFUL_LIFE_MAX_YEARS}, or empty to use the pack's.`);
    }
    const existing = await ctx.scope.store.workExpenses.find(transactionId);
    if (!existing || existing.state !== "confirmed") throw new OperationNotFound("That Transaction is not a Work expense.");
    await ctx.scope.store.workExpenses.save({ ...existing, usefulLifeYears, setAt: new Date().toISOString() });
    return viewFor(ctx, transactionId);
  },
});

export type WorkExpensesInput = {
  /** The Tax year of the purchase date. */
  year: number;
  limit?: number;
  /** Zero-based page, for the screen; clamped to the pages that exist. Ignored when `cursor` is given. */
  page?: number;
  /** Resume after this position. Opaque; issued by a previous call for the same year. */
  cursor?: string;
};

export type WorkExpensesList = {
  year: number;
  rows: WorkExpenseView[];
  /** Over the whole year, never the page. */
  total: number;
  /** The cursor for the page after this one; null on the last. */
  next: string | null;
  page: number;
  pageCount: number;
  pageSize: number;
};

type After = { date: string; transactionId: number };
const isAfter = (raw: unknown): After | null => {
  const r = raw as { date?: unknown; transactionId?: unknown } | null;
  return r && typeof r === "object" && typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date)
    && typeof r.transactionId === "number" && Number.isInteger(r.transactionId)
    ? { date: r.date, transactionId: r.transactionId } : null;
};

/**
 * The Work expenses of one Tax year, newest purchase first, one page at a time. The database
 * pages it (a row exists per purchase the reader marks, so it grows with the history), by page
 * number for the screen and by cursor for a caller that walks it.
 */
export const listWorkExpenses = defineOperation<WorkExpensesInput, WorkExpensesList>({
  name: "listWorkExpenses",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx, input) => {
    if (!Number.isInteger(input.year) || input.year < 1900 || input.year > 9999) {
      throw new OperationRefused("Name a Tax year, as a four-digit year.");
    }
    const pageSize = clampLimit(input.limit);
    const print = fingerprint({ year: input.year });
    const after = input.cursor === undefined ? null : decodeCursor(input.cursor, print, isAfter);
    const store = ctx.scope.store.workExpenses;
    /* Count first, so a hand-edited page lands on the last real one rather than on a convincing empty list. */
    const { total } = await store.page(input.year, "confirmed", { limit: 1, offset: 0 });
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const asked = Number.isInteger(input.page) ? Math.max(input.page!, 0) : 0;
    const page = after ? 0 : Math.min(asked, pageCount - 1);
    const peeked = await store.page(input.year, "confirmed", {
      limit: peek(pageSize), offset: page * pageSize, after,
    });
    const { items, next } = windowOf(peeked.rows, pageSize, (r): After => ({ date: r.date, transactionId: r.transactionId }));
    return {
      year: input.year, rows: items.map(viewOf), total, page, pageCount, pageSize,
      next: next ? encodeCursor(next, print) : null,
    };
  },
});
