"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import {
  awaitJobResult, getAdvice, requestAdviceRefresh, type AdviceView,
} from "@/services/advice";
import { JobBusy } from "@/services/jobs";
import { OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   ADAPTERS NOW (khipu-private#257): each resolves the session and calls the Operation in
   `src/services/advice.ts`. The refresh is a job, and this action WAITS for it in
   the server, so the button keeps its one-click behaviour while an agent over
   HTTP gets the `202` (the same shape as `app/ai/actions.ts`). A refusal and a
   refresh already running come back as `{ ok: false, message }`, as they always did.
--------------------------------------------------------------------------- */

/** Manual regeneration, from the button on the overview. Always forces. */
export async function refreshAdvice(): Promise<
  { ok: true; cached: AdviceView } | { ok: false; message: string }
> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestAdviceRefresh(ctx, undefined);
    const cached = await awaitJobResult<AdviceView>(ctx, job);
    revalidatePath("/");
    return { ok: true, cached };
  } catch (e) {
    if (e instanceof OperationRefused || e instanceof JobBusy) return { ok: false, message: e.message };
    throw e;
  }
}

export async function readAdvice() {
  const scope = await currentScope();
  return getAdvice(sessionContext(scope), undefined);
}
