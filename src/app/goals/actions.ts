"use server";
import { currentScope } from "@/lib/auth/current";
import type { GoalInput, PensionInput, StateProvisionInput } from "@/services/goals";
import {
  createGoal as create, createPension as createPensionOp, deleteGoal as remove,
  createStateProvision as createStateProvisionOp, deletePension as removePensionOp,
  deleteStateProvision as removeStateProvisionOp, updateStateProvision as updateStateProvisionOp, updateGoal as update, updatePension as updatePensionOp,
} from "@/services/goals";
import { acceptGoalSuggestion as acceptOp, suggestGoals as suggestGoalsOp } from "@/services/goal-suggestions";
import { JobBusy } from "@/services/jobs";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   The browser's way in, and an adapter since khipu-private#252: each action resolves the
   session, calls the Operation in `src/services/goals.ts` and shapes the answer
   for the form. Every refusal this feature turns on lives there, where a unit
   test and the API reach it too.

   STILL THIN, STILL RESOLVING THE SCOPE HERE: an action takes its identity from
   a session cookie, and `server-action-scope.test.ts` holds every exported
   action to calling `currentScope()` itself.

   NO `revalidatePath` IN THIS FILE, and that is deliberate. Every route is
   `force-dynamic`, so there is no cached payload to invalidate and the call can
   only cost: it forces a whole-dashboard re-render INSIDE the action's own
   reply, so the caller waits for it before hearing that its write succeeded.
   Measured elsewhere in this app at 1,318ms against 63ms. The Goals view pairs
   every mutation with `useRefresh()`, which does the same work off the critical
   path.
--------------------------------------------------------------------------- */

const refusal = (e: unknown) => {
  if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
  throw e;
};

export async function createGoal(draft: GoalInput) {
  const scope = await currentScope();
  try {
    const r = await create(sessionContext(scope), draft);
    return { ok: true as const, message: `Added ${r.name}.`, id: r.id };
  } catch (e) { return refusal(e); }
}

export async function updateGoal(id: string, draft: GoalInput) {
  const scope = await currentScope();
  try {
    const r = await update(sessionContext(scope), { id, change: draft });
    return { ok: true as const, message: `Saved ${r.name}.`, id: r.id };
  } catch (e) {
    /* A Goal that is gone used to throw to the error boundary; it still does. */
    if (e instanceof OperationNotFound) throw e;
    return refusal(e);
  }
}

/* ASKING A MODEL WHICH GOALS TO TAKE UP (khipu-private#289). A JOB, like the valuation lookup:
   this starts it and answers with the id, and the screen polls `/internal/jobs/<id>`
   (a route handler, never an action — an action's reply would re-render the page
   every tick). It creates nothing; accepting a proposal is `createGoal` above. */
export type GoalSuggestionStart = { ok: true; jobId: string } | { ok: false; message: string };

export async function requestGoalSuggestions(): Promise<GoalSuggestionStart> {
  const scope = await currentScope();
  try {
    const job = await suggestGoalsOp(sessionContext(scope), undefined);
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: "Goals are already being suggested." };
    return refusal(e);
  }
}

/* ACCEPTING A SUGGESTION sends the candidate's id and nothing else: the figure and
   the date are recomputed in the Operation, never taken from the screen. */
export async function acceptGoalSuggestion(candidateId: string) {
  const scope = await currentScope();
  try {
    const r = await acceptOp(sessionContext(scope), { candidateId });
    return { ok: true as const, message: `Added ${r.name}.`, id: r.id };
  } catch (e) { return refusal(e); }
}

export async function removeGoal(id: string) {
  const scope = await currentScope();
  const { name } = await remove(sessionContext(scope), { id });
  return { ok: true as const, message: `Removed ${name}.` };
}

/* THE RETIREMENT READING'S WRITES (khipu-private#60), the same three-action shape. */
export async function createPension(draft: PensionInput) {
  const scope = await currentScope();
  try {
    const r = await createPensionOp(sessionContext(scope), draft);
    return { ok: true as const, message: `Recorded ${r.name}.`, id: r.id };
  } catch (e) { return refusal(e); }
}

export async function updatePension(id: string, draft: PensionInput) {
  const scope = await currentScope();
  try {
    const r = await updatePensionOp(sessionContext(scope), { id, change: draft });
    return { ok: true as const, message: `Saved ${r.name}.`, id: r.id };
  } catch (e) {
    if (e instanceof OperationNotFound) throw e;
    return refusal(e);
  }
}

export async function removePension(id: string) {
  const scope = await currentScope();
  const { name } = await removePensionOp(sessionContext(scope), { id });
  return { ok: true as const, message: `Removed ${name}.` };
}

/* STATE PROVISION'S WRITES (khipu-private#63), the same three-action shape. */
export async function createStateProvision(draft: StateProvisionInput) {
  const scope = await currentScope();
  try {
    const r = await createStateProvisionOp(sessionContext(scope), draft);
    return { ok: true as const, message: `Recorded ${r.name}.`, id: r.id };
  } catch (e) { return refusal(e); }
}

export async function updateStateProvision(id: string, draft: StateProvisionInput) {
  const scope = await currentScope();
  try {
    const r = await updateStateProvisionOp(sessionContext(scope), { id, change: draft });
    return { ok: true as const, message: `Saved ${r.name}.`, id: r.id };
  } catch (e) {
    if (e instanceof OperationNotFound) throw e;
    return refusal(e);
  }
}

export async function removeStateProvision(id: string) {
  const scope = await currentScope();
  const { name } = await removeStateProvisionOp(sessionContext(scope), { id });
  return { ok: true as const, message: `Removed ${name}.` };
}
