"use server";
import { headers } from "next/headers";
import { currentScope } from "@/lib/auth/current";
import { psuHeadersFrom } from "@/services/bank-connections";
import { JobBusy } from "@/services/jobs";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { dismissWrappedNotice, wrapYear } from "@/services/wrapped";

/* ---------------------------------------------------------------------------
   The Wrap button's way in (#152): resolve the session, start the wrap job, hand
   back its id for the screen to poll at `/internal/jobs/<id>`.

   THE SAME OPERATION `POST /wrapped/{year}` CALLS, so the button and an agent
   start the same job and meet the same refusals: a year not open yet, a year
   already wrapped. No `revalidatePath`: the screen refreshes itself when the job
   finishes (AGENTS.md § Performance, mistake 3).

   THE READER IS PRESENT: they pressed Wrap, and the wrap's first step is a sync. Their
   PSU headers are captured here, as the Sync button's action captures them, and travel
   with the job to each bank (ADR-0017).
--------------------------------------------------------------------------- */

export type WrapStart = { ok: true; jobId: string } | { ok: false; message: string };

export async function wrapMyYear(year: number): Promise<WrapStart> {
  const scope = await currentScope();
  try {
    const job = await wrapYear(sessionContext(scope), { year, psu: psuHeadersFrom(await headers()) });
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: `Your ${year} is already being wrapped.` };
    if (e instanceof OperationRefused || e instanceof OperationNotFound) return { ok: false, message: e.message };
    throw e;
  }
}

/* --- #161 --- */
/**
 * The Overview notice's Dismiss (#161). The notice hides itself on the press; the
 * next visit reads the dismissal back, so no `revalidatePath` and no refresh.
 */
export async function dismissWrappedNoticeAction(year: number): Promise<{ ok: boolean }> {
  const scope = await currentScope();
  try {
    await dismissWrappedNotice(sessionContext(scope), { year });
    return { ok: true };
  } catch (e) {
    if (e instanceof OperationNotFound) return { ok: false };
    throw e;
  }
}
/* --- end #161 --- */
