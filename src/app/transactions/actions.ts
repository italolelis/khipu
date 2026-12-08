"use server";
/* ---------------------------------------------------------------------------
   THE TRANSACTION ACTIONS, AS CALLERS (khipu-private#244). Every body that used to live here
   is an Operation in `src/services/transactions.ts`, the same one
   `PATCH /transactions/{id}` and its siblings reach, so a screen and an agent
   cannot disagree about what a categorisation, a split or a manual row is.
   What stays is what only a screen has: `currentScope()` (which
   `server-action-scope.test.ts` requires each action to call itself),
   `revalidatePath`, and the `{ ok, message }` shape the table reads. A refusal
   arrives as an `OperationRefused` and leaves as `{ ok: false, message }`.
--------------------------------------------------------------------------- */
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import {
  applyTransactionCategory, createManualTransaction, deleteManualTransaction as deleteManualTransactionOp,
  getTransactionFiling, getTransactionSplits, replaceTransactionSplits, updateTransaction,
  type CategoryApplyTo,
} from "@/services/transactions";
import { OperationRefused, sessionContext } from "@/services/operation";
import { confirmRule, deleteRule, updateRule } from "@/services/rules";
import { settleReviewGroup } from "@/services/review";
import { plural } from "@/lib/format";
import { markWorkExpense, undoWorkExpense } from "@/services/work-expenses";

const refresh = () => { revalidatePath("/"); revalidatePath("/transactions"); };

/**
 * A refusal is an answer, anything else is a bug. The one place that rule is
 * written: `refusable`, `previewCategory` and `ruleDecision` all go through it.
 */
async function attempt<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, value: await run() };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
    throw e;
  }
}

async function refusable<T extends { message: string }>(run: () => Promise<T>) {
  const r = await attempt(run);
  return r.ok ? { ok: true as const, message: r.value.message } : r;
}

/**
 * Mark a purchase as a Work expense (#58). The share is a fraction in (0, 1] and has no
 * default: the Operation refuses without one, so a form that forgot it cannot guess.
 */
export async function markAsWorkExpense(id: number, itemKind: string, workShare: number) {
  const scope = await currentScope();
  const r = await attempt(() => markWorkExpense(sessionContext(scope), { transactionId: id, itemKind, workShare }));
  if (!r.ok) return r;
  refresh();
  return { ok: true as const, message: `Marked as a Work expense for ${r.value.year}.` };
}

export async function undoAsWorkExpense(id: number) {
  const scope = await currentScope();
  const r = await refusable(() => undoWorkExpense(sessionContext(scope), { transactionId: id }));
  if (r.ok) refresh();
  return r;
}

/** Set one transaction's category by hand. Rules will never overwrite it. An empty id clears it. */
export async function categorise(id: number, categoryId: string) {
  const scope = await currentScope();
  const r = await refusable(() =>
    updateTransaction(sessionContext(scope), { id, patch: { categoryId: categoryId || null } }));
  if (r.ok) refresh();
  return r;
}

export async function markInternal(id: number, internal: boolean) {
  const scope = await currentScope();
  const r = await refusable(() =>
    updateTransaction(sessionContext(scope), { id, patch: { isInternal: internal } }));
  if (r.ok) refresh();
  return r;
}

/**
 * What a Category change would do to totals, before the reader saves it. The
 * SAME Operation as `applyCategory`, with `dryRun`: the delta is measured by the
 * server inside the write's transaction and rolled back, never estimated here.
 * A refusal comes back as its message, so the drawer can say why a choice is
 * unavailable instead of showing a delta.
 */
export async function previewCategory(id: number, categoryId: string | null, applyTo: CategoryApplyTo) {
  const scope = await currentScope();
  const r = await attempt(() => applyTransactionCategory(
    sessionContext(scope), { id, categoryId, applyTo }, { dryRun: true }));
  return r.ok ? { ok: true as const, delta: r.value.delta, ids: r.value.ids } : r;
}

/** Change a Category the way the drawer's "apply to" choice says: this row, the merchant's rows, or a Rule. */
export async function applyCategory(id: number, categoryId: string | null, applyTo: CategoryApplyTo) {
  const scope = await currentScope();
  const r = await refusable(() =>
    applyTransactionCategory(sessionContext(scope), { id, categoryId, applyTo }));
  if (r.ok) { refresh(); revalidatePath("/accounts"); }
  return r;
}

/** How a row is filed and why, for the drawer. */
export async function filingFor(id: number) {
  const scope = await currentScope();
  return getTransactionFiling(sessionContext(scope), { id });
}

/** Divide one payment between several categories; an empty list is the undo. */
export async function saveSplits(
  id: number, parts: Array<{ categoryId: string | null; amount: number; note?: string | null }>,
) {
  const scope = await currentScope();
  const r = await refusable(() => replaceTransactionSplits(sessionContext(scope), { id, parts }));
  if (r.ok) refresh();
  return r;
}

/** What a transaction is currently divided into. Empty when it is not split. */
export async function splitsFor(id: number) {
  const scope = await currentScope();
  return getTransactionSplits(sessionContext(scope), { id });
}

export type NewTransaction = {
  accountId: string;
  date: string;
  /** Signed. Negative is money out, same convention as every imported row. */
  amount: number;
  description: string;
  counterparty?: string | null;
  categoryId?: string | null;
  note?: string | null;
};

export async function createTransaction(input: NewTransaction) {
  const scope = await currentScope();
  const r = await refusable(() => createManualTransaction(sessionContext(scope), input));
  if (r.ok) refresh();
  return r;
}

/** Delete a hand-entered row. Imported rows are not deletable — re-import owns them. */
export async function deleteManualTransaction(id: number) {
  const scope = await currentScope();
  const r = await refusable(() => deleteManualTransactionOp(sessionContext(scope), { id }));
  if (r.ok) refresh();
  return r;
}

/**
 * Settle one merchant group of the Needs review queue (khipu-private#414). `future` also makes
 * a reader Rule; otherwise the group is filed by hand and nothing else is written.
 */
export async function settleGroup(
  merchantKey: string, currency: string, categoryId: string, future: boolean,
) {
  const scope = await currentScope();
  const r = await refusable(() =>
    settleReviewGroup(sessionContext(scope), { merchantKey, currency, categoryId, future }));
  if (r.ok) { refresh(); revalidatePath("/transactions/review"); }
  return r;
}

/* ---------------------------------------------------------------------------
   MODEL RULES IN REVIEW (khipu-private#418, ADR-0031). Three decisions on a Rule the model
   wrote, each a call into the Rules Operations the Rules screen and the API
   reach: confirm (`confirmRule`), edit (`updateRule`, which also confirms, since
   the reader has now acted on it) and delete (`deleteRule`, which releases what
   it filed back to the queue). A rule that is gone, or not the owner's, is
   answered as a message, because a stale click is not a crash.
--------------------------------------------------------------------------- */
async function ruleDecision(run: () => Promise<string>) {
  const r = await attempt(run);
  if (!r.ok) return r;
  refresh();
  revalidatePath("/transactions/review");
  revalidatePath("/rules");
  return { ok: true as const, message: r.value };
}

/** The reader accepts a model's Rule as it stands. */
export async function confirmModelRule(id: number) {
  const scope = await currentScope();
  return ruleDecision(async () => {
    await confirmRule(sessionContext(scope), { id });
    return "Rule confirmed.";
  });
}

/** The reader points a model's Rule at another Category; that confirms it. */
export async function reviseModelRule(id: number, categoryId: string) {
  const scope = await currentScope();
  return ruleDecision(async () => {
    const out = await updateRule(sessionContext(scope), {
      id, patch: { categoryId, marksInternal: false, confirmed: true },
    });
    return `Rule confirmed under the new category, ${plural(out.recategorised, "transaction")} re-filed.`;
  });
}

/** The reader deletes a model's Rule; what it filed goes back to the queue. */
export async function discardModelRule(id: number) {
  const scope = await currentScope();
  return ruleDecision(async () => {
    const out = await deleteRule(sessionContext(scope), { id });
    const n = out.impact.transactions;
    return `Rule deleted, ${plural(n, "transaction")} back in the queue.`;
  });
}
