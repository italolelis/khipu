"use server";
import { currentScope } from "@/lib/auth/current";
import { JobBusy } from "@/services/jobs";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { wrapYear } from "@/services/wrapped";

/* ---------------------------------------------------------------------------
   The Wrap button's way in (#152): resolve the session, start the wrap job, hand
   back its id for the screen to poll at `/internal/jobs/<id>`.

   THE SAME OPERATION `POST /wrapped/{year}` CALLS, so the button and an agent
   start the same job and meet the same refusals: a year not open yet, a year
   already wrapped. No `revalidatePath`: the screen refreshes itself when the job
   finishes (AGENTS.md § Performance, mistake 3).
--------------------------------------------------------------------------- */

export type WrapStart = { ok: true; jobId: string } | { ok: false; message: string };

export async function wrapMyYear(year: number): Promise<WrapStart> {
  const scope = await currentScope();
  try {
    const job = await wrapYear(sessionContext(scope), { year });
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: `Your ${year} is already being wrapped.` };
    if (e instanceof OperationRefused || e instanceof OperationNotFound) return { ok: false, message: e.message };
    throw e;
  }
}
