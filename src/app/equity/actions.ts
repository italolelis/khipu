"use server";

import { currentScope } from "@/lib/auth/current";
import type { AssumptionInput } from "@/lib/equity";
import type { EmployerInput, GrantInput } from "@/services/equity";
import {
  addLiquidation, addTranche, createEmployer, createGrant, deleteEmployer, deleteGrant,
  formAmount, removeLiquidation as removeLiquidationOp, removeTranche as removeTrancheOp,
  requestNewsCheck, setEmployerPrice,
  setNewsWatch as setNewsWatchOp, updateEmployer, updateGrant,
  type NewsCheckResult,
} from "@/services/equity";
import { awaitJobResult } from "@/services/ai";
import { JobBusy } from "@/services/jobs";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THESE ARE ADAPTERS NOW (khipu-private#256): each resolves the session, calls the Operation
   in `src/services/equity.ts` and shapes the answer for the dialog. What a grant
   accepts, what a payout says about itself and what the model may be sent all
   live there — read its header before adding anything here.

   EVERY REFUSAL FROM THE SERVICE BECOMES A SENTENCE THE READER SEES. The records
   throw with prose — "The grant date is not a real date (use YYYY-MM-DD)." — and
   `fail` hands that string straight back rather than a generic failure. Same
   arrangement, and the same reason, as `app/property/actions.ts`.

   NO `revalidatePath`: every route here is `force-dynamic`, so there is no cached
   payload to invalidate and the call can only force a re-render that ships inside
   the action's own response. The view pairs its writes with `useRefresh()`.

   THE MODEL CALLS ARE JOBS AND THESE WAIT FOR THEM IN THE SERVER, so the
   dialogs keep their one-click behaviour while an agent over HTTP gets a `202`.
   THE PLAN DOCUMENT'S TEXT IS NEVER STORED. Reading it is a plain Operation that
   answers with the text, and the term extraction's stored result carries only
   where each cited sentence sits, not the sentence.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string; id?: number } | { ok: false; message: string };

const fail = (e: unknown): { ok: false; message: string } => {
  if (e instanceof OperationRefused || e instanceof OperationNotFound || e instanceof JobBusy) {
    return { ok: false, message: e.message };
  }
  /* A BUG IS NOT A SENTENCE FOR THE FORM. Only what the Service said on purpose
     is shown; anything else is a defect and propagates. */
  throw e;
};

export async function saveEmployer(id: number | null, input: EmployerInput): Promise<Result> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    if (id === null) {
      const out = await createEmployer(ctx, input);
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await updateEmployer(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

export async function saveGrant(id: number | null, input: GrantInput): Promise<Result> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    if (id === null) {
      const out = await createGrant(ctx, input);
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await updateGrant(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

/** Add a Tranche typed by hand. The date and the count arrive as raw form text. */
export async function saveTranche(grantId: number, vestsOn: string, units: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await addTranche(sessionContext(scope), { grantId, vestsOn, units: formAmount(units) });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/** Remove a Tranche by the date it vests on. */
export async function removeTranche(grantId: number, vestsOn: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await removeTrancheOp(sessionContext(scope), { grantId, vestsOn });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/** Put a price on file for an employer, or take one off (`null`). */
export async function savePrice(employerId: number, price: AssumptionInput | null): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await setEmployerPrice(sessionContext(scope), { employerId, price });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/** Record a payout, with the deposit it settled where the reader picked one. */
export async function saveLiquidation(
  grantId: number, units: string, amount: string, gross: string, currency: string,
  receivedOn: string | null, dueOn: string | null, transactionId: number | null,
): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await addLiquidation(sessionContext(scope), {
      grantId,
      units: formAmount(units),
      /* NULL, NOT NaN, WHEN NOTHING WAS TYPED. An empty net is the normal case:
         the deposit supplies it. NaN would fail validation on the very path the
         form is designed to leave blank. */
      amount: amount.trim() ? formAmount(amount) : null,
      gross: gross.trim() ? formAmount(gross) : null,
      currency, receivedOn, dueOn, transactionId,
    });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeLiquidation(id: number): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await removeLiquidationOp(sessionContext(scope), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/* ---------------------------------------------------------------------------
   FINANCING NEWS. The only action in this app that causes a second hop, gated on
   the EMPLOYER'S own switch, and turning it off clears what was found in the
   same call — a reader who withdraws consent and still sees articles about their
   employer has been told the switch does something it does not.
--------------------------------------------------------------------------- */

/** What a check produced, for the badge and nothing else. The events come back through `useRefresh()`. */
export type NewsCheck =
  | { ok: true; model: string; checkedAt: string }
  | { ok: false; message: string };

export async function setNewsWatch(id: number, on: boolean): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await setNewsWatchOp(sessionContext(scope), { id, on });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

export async function checkNews(id: number): Promise<NewsCheck> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestNewsCheck(ctx, { id });
    const r = await awaitJobResult<NewsCheckResult>(ctx, job);
    return { ok: true, model: r.model, checkedAt: r.checkedAt };
  } catch (e) {
    return fail(e);
  }
}

export async function removeGrant(id: number): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await deleteGrant(sessionContext(scope), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/* NO `employerImpact` ACTION: `listEmployers` carries `grants` per row, so the
   dialog writes its sentence from the props it was rendered with. The Service's
   `deleteEmployer` still guards the server side, and answers with the count. */

export async function removeEmployer(id: number): Promise<Result> {
  const scope = await currentScope();
  try {
    const out = await deleteEmployer(sessionContext(scope), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}
