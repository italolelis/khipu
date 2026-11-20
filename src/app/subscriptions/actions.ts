"use server";
import { currentScope } from "@/lib/auth/current";
import type { Subscription, SubscriptionInput } from "@/lib/subscriptions";
import type { Letter } from "@/lib/subscriptions/letter";
import type { Candidate } from "@/lib/subscriptions/detect";
import type { CheckedTerms } from "@/lib/ai/validate";
import { awaitJobResult } from "@/services/ai";
import { JobBusy } from "@/services/jobs";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import {
  applyTerms as applyTermsOp, confirmSubscriptionProposals, confirmTerms as confirmTermsOp,
  createSubscription, deleteSubscription, dismissSubscriptionProposals, draftCancellation as draftOp,
  endSubscription as endOp, getSubscriptionProposals, getUnattachedSubscriptionCharges,
  linkSubscriptionCharge, lookUpTerms as lookUpTermsOp, rematchSubscriptions,
  reviveSubscription as reviveOp, setSubscriptionKind, unlinkSubscriptionCharge, updateSubscription,
  type TermsLookupResult,
} from "@/services/subscriptions";

/* ---------------------------------------------------------------------------
   THESE ARE ADAPTERS NOW (khipu-private#253): each one resolves the session, calls the
   Operation in `src/services/subscriptions.ts` and shapes the answer for the
   dialogs and the page. Validation, the transaction, the dry run and the audit
   row live there, so none of them can be forgotten here, and
   `services/__tests__/import-graph.test.ts` fails if this file starts reaching
   past the Service again.

   `currentScope()` IS CALLED IN EACH BODY, not hidden in a helper, because
   `server-action-scope.test.ts` looks for it there.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string } | { ok: false; message: string };

/**
 * Say so when an action was slow, with a number.
 *
 * A reader reported a save that "took forever" and then completed. It could not
 * be reproduced — production measures 64ms end to end even with the refresh
 * artificially delayed by three seconds — and the first hypothesis (a React
 * transition holding the dialog open) was tested and refuted. Rather than guess
 * a third time, the next occurrence should leave evidence.
 *
 * Only above the threshold, so this is silent in the normal case rather than
 * another line of log nobody reads. A write blocked behind SQLite's 5s
 * `busy_timeout`, a cold dev compile and a genuinely slow query all look the
 * same to a reader watching a greyed button; they do not look the same here.
 */
const SLOW_MS = 1000;
const slow = (label: string, began: number) => {
  const took = Date.now() - began;
  if (took >= SLOW_MS) console.warn(`[khipu] ${label} took ${took}ms`);
};

/** A refusal is an answer for the reader; anything else is a bug and propagates. */
const fail = (e: unknown): { ok: false; message: string } => {
  if (e instanceof OperationRefused || e instanceof JobBusy) return { ok: false, message: e.message };
  throw e;
};

/* NO `revalidatePath` IN THIS FILE, and that is deliberate.
 *
 * Every route this feature appears on is `force-dynamic`, so there is no cached
 * payload to invalidate — `revalidatePath` could only ever do one thing here,
 * which is force Next to re-render the route and ship it as part of the action's
 * OWN response. That made a save take 1,318ms to put a row on screen, because
 * the reply waited for the entire dashboard — portfolio performance, dividends,
 * signals, advice — to recompute for a change that touched none of them.
 *
 * Dropping it took the same save to 139ms, measured in a browser. The client
 * calls `router.refresh()` straight afterwards, which fetches exactly the same
 * fresh tree without blocking the reply. See lib/use-refresh.ts.
 */

/**
 * Save, and hand the finished row back.
 *
 * THE ROW IS RETURNED SO THE LIST CAN SHOW IT IMMEDIATELY. `router.refresh()`
 * re-runs the WHOLE dashboard server tree — portfolio performance, dividends,
 * signals, advice — none of which a new subscription changed, and all of which a
 * reader waits for before their row appears. Returning the computed row lets the
 * view render it at once and let the full refresh land whenever it lands.
 *
 * It is the row the SERVER computed, not an optimistic guess: the derived fields
 * (the next charge, the deadline, the annualised cost) come from the same
 * functions the list uses, so nothing shown early can disagree with what arrives
 * later.
 */
export async function saveSubscription(
  id: number | null, input: SubscriptionInput,
): Promise<Result & { id?: number; row?: Subscription }> {
  const began = Date.now();
  try {
    const ctx = sessionContext(await currentScope());
    const out = id === null
      ? await createSubscription(ctx, { input })
      : await updateSubscription(ctx, { id, patch: input });
    return { ok: true, message: out.message, id: out.id, row: out.subscription };
  } catch (e) { return fail(e); }
  finally { slow("saveSubscription", began); }
}

export async function removeSubscription(id: number): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await deleteSubscription(ctx, { id })).message };
  } catch (e) { return fail(e); }
}

/** Change what kind of thing this is. */
export async function saveKind(id: number, kind: string): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await setSubscriptionKind(ctx, { id, kind })).message };
  } catch (e) { return fail(e); }
}

/** Mark as cancelled without losing the history. */
export async function endSubscription(id: number, on: string): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await endOp(ctx, { id, on })).message };
  } catch (e) { return fail(e); }
}

export async function reviveSubscription(id: number): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await reviveOp(ctx, { id })).message };
  } catch (e) { return fail(e); }
}

/* ------------------------------ proposals ------------------------------- */

export async function detected() {
  const ctx = sessionContext(await currentScope());
  return getSubscriptionProposals(ctx, undefined);
}

/** The Service re-detects and picks by key; it never trusts the charges a client names. */
export async function confirmProposals(candidates: Candidate[]): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    const out = await confirmSubscriptionProposals(ctx, { keys: candidates.map((c) => c.key) });
    return { ok: true, message: out.message };
  } catch (e) { return fail(e); }
}

export async function dismissProposals(candidates: Candidate[]): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    const out = await dismissSubscriptionProposals(ctx, { keys: candidates.map((c) => c.key) });
    return { ok: true, message: out.message };
  } catch (e) { return fail(e); }
}

/** Pull newly imported charges into the subscriptions they belong to. */
export async function rematch(): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await rematchSubscriptions(ctx, undefined)).message };
  } catch (e) { return fail(e); }
}

/* ---------------------------- charges by hand --------------------------- */

export async function candidateCharges() {
  const ctx = sessionContext(await currentScope());
  return (await getUnattachedSubscriptionCharges(ctx, { limit: 200 })).items;
}

export async function linkCharge(subscriptionId: number | null, transactionId: number): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    const out = subscriptionId === null
      ? await unlinkSubscriptionCharge(ctx, { transactionId })
      : await linkSubscriptionCharge(ctx, { id: subscriptionId, transactionId });
    return { ok: true, message: out.message };
  } catch (e) {
    if (e instanceof OperationNotFound) return { ok: false, message: e.message };
    return fail(e);
  }
}

/* --------------------------- researched terms --------------------------- */

/**
 * Ask the assistant for a provider's cancellation terms.
 *
 * PROPOSES ONLY. Nothing is written here — the reader sees what was found, what
 * it was based on, and what was thrown away by the checks, and applies it or does
 * not. The lookup is a job now: the action starts it and waits in this process, so
 * the dialog keeps its one-click behaviour while an API client gets a `202`.
 */
export async function lookUpTerms(ids: number[]): Promise<
  /* `costUsd` TRAVELS WITH `model`, and it did not once. docs/concepts/design.md says the two
     together are "not optional in this app" — what produced a figure and what it
     cost to produce is the provenance the reader needs to decide whether to press
     it again. */
  | {
      ok: true; found: Array<CheckedTerms & { id: number; name: string }>;
      model: string; costUsd: number; note: string;
    }
  | { ok: false; message: string }
> {
  try {
    const ctx = sessionContext(await currentScope());
    const job = await lookUpTermsOp(ctx, { ids });
    const r = await awaitJobResult<TermsLookupResult>(ctx, job);
    return {
      ok: true, model: r.model, costUsd: r.costUsd, note: r.note,
      found: r.found.map(({ subscriptionId, ...terms }) => ({ ...terms, id: subscriptionId })),
    };
  } catch (e) { return fail(e); }
}

/** Apply a researched set, marked as researched rather than confirmed. */
export async function applyTerms(id: number, terms: CheckedTerms): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await applyTermsOp(ctx, { id, terms })).message };
  } catch (e) { return fail(e); }
}

/** The reader has checked the terms against the contract. */
export async function confirmTerms(id: number): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, message: (await confirmTermsOp(ctx, { id })).message };
  } catch (e) { return fail(e); }
}

/* ------------------------------- the letter ----------------------------- */

export async function draftCancellation(
  id: number, language: "en" | "de",
): Promise<{ ok: true; letter: Letter } | { ok: false; message: string }> {
  try {
    const ctx = sessionContext(await currentScope());
    return { ok: true, letter: await draftOp(ctx, { id, language }) };
  } catch (e) {
    if (e instanceof OperationNotFound) return { ok: false, message: "That subscription is no longer here." };
    return fail(e);
  }
}
