"use server";
import { currentScope } from "@/lib/auth/current";
import {
  setTaxResidence, updateTaxDocument, updateTaxFiling, updateTaxLine, updateTaxOccupation,
  type TaxDocumentChange, type TaxLineChange,
} from "@/services/tax";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
/* --- #47 --- */
import { updateAccount } from "@/services/accounts";
import {
  confirmTaxClassifications, proposeTaxClassifications, setTaxClassification,
} from "@/services/tax-classification";
import { JobBusy } from "@/services/jobs";
/* --- end #47 --- */
import { confirmWorkExpense, rejectWorkExpense, setWorkExpenseUsefulLife, undoWorkExpense } from "@/services/work-expenses"; // #60, #62
import { proposeWorkExpenses } from "@/services/work-expense-proposals"; // #62

/* ---------------------------------------------------------------------------
   The Tax section's writes, from the browser (#46). Thin, like every action
   since ADR-0009: resolve the session, call the Operation in
   `src/services/tax.ts`, shape the reply for the screen. Every refusal (a line
   the year's pack does not declare, a year with no pack, a figure that is not
   one) is the Service's, where the API reaches it too.

   NO `revalidatePath`: every route is `force-dynamic`, and the views pair each
   write with `useRefresh()` so the reply is not held for a re-render.
--------------------------------------------------------------------------- */

type Reply = { ok: true } | { ok: false; message: string };

const refusal = (e: unknown): { ok: false; message: string } => {
  if (e instanceof OperationRefused || e instanceof OperationNotFound) return { ok: false, message: e.message };
  throw e;
};

/** A line ticked as entered, or the reader's own figure set or cleared. */
export async function markTaxLine(year: number, line: string, change: TaxLineChange): Promise<Reply> {
  const scope = await currentScope();
  try {
    await updateTaxLine(sessionContext(scope), { year, line, change });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/** A document ticked as gathered, or its note written. */
export async function markTaxDocument(year: number, document: string, change: TaxDocumentChange): Promise<Reply> {
  const scope = await currentScope();
  try {
    await updateTaxDocument(sessionContext(scope), { year, document, change });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/** Where the reader was resident for an ended Tax year. */
export async function recordTaxResidence(year: number, country: string, changedResidence: boolean): Promise<Reply> {
  const scope = await currentScope();
  try {
    await setTaxResidence(sessionContext(scope), { year, country, changedResidence });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/* --- #47 ------------------------------------------------------------------- */

/** The reader's own Tax classification of one security. */
export async function classifyTaxSecurity(year: number, securityId: string, value: string): Promise<Reply> {
  const scope = await currentScope();
  try {
    await setTaxClassification(sessionContext(scope), { securityId, value, year });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/** Confirm a model's proposals, all those named at once. */
export async function confirmTaxProposals(year: number, securityIds: string[]): Promise<Reply> {
  const scope = await currentScope();
  try {
    await confirmTaxClassifications(sessionContext(scope), { securityIds, year });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

export type ClassificationResearch = { ok: true; jobId: string } | { ok: false; message: string };

/**
 * Start the model's research into what each unclassified security is. Proposals
 * only. ANSWERS WITH THE JOB'S ID, which the screen polls: it used to answer a
 * bare `ok`, so the screen could not tell running from finished from failed, and
 * a job that failed looked exactly like a press that did nothing.
 */
export async function researchTaxClassifications(year: number): Promise<ClassificationResearch> {
  const scope = await currentScope();
  try {
    const job = await proposeTaxClassifications(sessionContext(scope), { year });
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: "Classifications are already being proposed." };
    return refusal(e);
  }
}

/** The reader's Ownership share of an account, as a fraction; null returns it to the default. */
export async function setAccountShare(accountId: string, share: number | null): Promise<Reply> {
  const scope = await currentScope();
  try {
    await updateAccount(sessionContext(scope), { id: accountId, patch: { ownershipShare: share } });
    return { ok: true };
  } catch (e) { return refusal(e); }
}
/* --- end #47 --- */
/* --- #51 --- */
/** An ended year's pack marked Filed, or unfiled. Filing again takes a fresh snapshot. */
export async function markTaxFiled(year: number, filed: boolean): Promise<Reply> {
  const scope = await currentScope();
  try {
    await updateTaxFiling(sessionContext(scope), { year, filed });
    return { ok: true };
  } catch (e) { return refusal(e); }
}
/* --- end #51 --- */

/* --- #60 THE EMPLOYMENT READING'S WORK EXPENSES ---------------------------- */

/** A Work expense undone, from the Employment reading's list. */
export async function undoTaxWorkExpense(transactionId: number): Promise<Reply> {
  const scope = await currentScope();
  try {
    await undoWorkExpense(sessionContext(scope), { transactionId });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/** The reader's useful life for one Work expense, in whole years; `null` goes back to the pack's. */
export async function setTaxWorkItemLife(transactionId: number, usefulLifeYears: number | null): Promise<Reply> {
  const scope = await currentScope();
  try {
    await setWorkExpenseUsefulLife(sessionContext(scope), { transactionId, usefulLifeYears });
    return { ok: true };
  } catch (e) { return refusal(e); }
}
/* --- end #60 --- */

/* --- #61 --- */
/**
 * The occupation for one Tax year: confirm the profile's offer, or state this year's own. The profile is never
 * written here. A blank value takes the confirmation back.
 */
export async function confirmTaxOccupation(year: number, occupation: string | null): Promise<Reply> {
  const scope = await currentScope();
  try {
    await updateTaxOccupation(sessionContext(scope), { year, occupation });
    return { ok: true };
  } catch (e) { return refusal(e); }
}
/* --- end #61 --- */

/* --- #62 A MODEL'S WORK EXPENSE PROPOSALS ------------------------------------ */

/**
 * Start the proposal job for one Tax year, from the Assist's button (and only from it: nothing runs on a page
 * load or after a sync). Returns the job to follow through `/internal/jobs/<id>`, never an action, whose reply
 * would re-render the page every tick.
 */
export async function proposeTaxWorkExpenses(year: number): Promise<{ ok: true; jobId: string } | { ok: false; message: string }> {
  const scope = await currentScope();
  try {
    const job = await proposeWorkExpenses(sessionContext(scope), { year });
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: "Work expenses are already being looked for." };
    return refusal(e);
  }
}

/** A proposal confirmed, stating the item kind (the model's, or the reader's change of it) and the share for work. */
export async function confirmTaxWorkExpense(transactionId: number, itemKind: string, workShare: number): Promise<Reply> {
  const scope = await currentScope();
  try {
    await confirmWorkExpense(sessionContext(scope), { transactionId, itemKind, workShare });
    return { ok: true };
  } catch (e) { return refusal(e); }
}

/** A proposal rejected: remembered, and never offered again. */
export async function rejectTaxWorkExpense(transactionId: number): Promise<Reply> {
  const scope = await currentScope();
  try {
    await rejectWorkExpense(sessionContext(scope), { transactionId });
    return { ok: true };
  } catch (e) { return refusal(e); }
}
/* --- end #62 --- */
