"use server";
import { currentScope } from "@/lib/auth/current";
import {
  createPension as createPensionOp, deletePension as removePensionOp,
  updatePension as updatePensionOp, type PensionInput,
} from "@/services/pensions";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   The browser's way in to a Reported pension: each action resolves the session,
   calls the Operation in `src/services/pensions.ts` and shapes the answer for the
   form. Every refusal lives in the Operation, where a unit test and the API reach
   it too. These were `app/goals/actions.ts`'s until Goals left core (#173); the
   pension list now sits on Net worth, the page whose total counts it.

   STILL RESOLVING THE SCOPE HERE: an action takes its identity from a session
   cookie, and `server-action-scope.test.ts` holds every exported action to
   calling `currentScope()` itself.

   NO `revalidatePath`. Every route is `force-dynamic`, so the call could only
   make the reply wait for a whole-dashboard re-render; the Net worth view pairs
   each mutation with `useRefresh()` instead.
--------------------------------------------------------------------------- */

const refusal = (e: unknown) => {
  if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
  throw e;
};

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
