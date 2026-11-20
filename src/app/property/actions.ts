"use server";

import { currentScope } from "@/lib/auth/current";
import { JobBusy } from "@/services/jobs";
import { sessionContext } from "@/services/operation";
import * as svc from "@/services/property";
import type {
  CheckedValuation, CostInput, InstalmentKind, PropertyInput, ValuationInput,
} from "@/services/property";

/* ---------------------------------------------------------------------------
   The only place a property is written FROM THE SCREEN, and since khipu-private#254 it writes
   nothing: every action is `currentScope()` and one call into `services/property`,
   the same Operations the HTTP API calls.

   EVERY REFUSAL FROM THE MODEL BECOMES A SENTENCE THE READER SEES. The write
   functions throw with prose on purpose — "The contract date is not a real date
   (use YYYY-MM-DD)." — and this hands that string straight back rather than
   replacing it with a generic failure. A form that says "something went wrong"
   about a date it could name is a form that makes the reader guess.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string; id?: number } | { ok: false; message: string };

const fail = (e: unknown): Result => ({
  ok: false,
  message: e instanceof Error ? e.message : "Something went wrong. Nothing was changed.",
});

/* ---------------------------------------------------------------------------
   NO `revalidatePath` IN THIS FILE, and that is deliberate.

   Every route here is `force-dynamic`, so there is no cached payload to
   invalidate — the call can only cost. What it does is force a re-render that
   ships inside the action's own response, so the caller waits for the whole
   dashboard to recompute before it hears that its write succeeded. Removing it
   from one save elsewhere in this app took 1,318ms to 63ms.

   Both property views already pair their writes with `useRefresh()`, which does
   the same work off the critical path. Having both was paying for the refresh
   twice and putting one of them in front of the reply.
--------------------------------------------------------------------------- */


export async function saveProperty(id: number | null, input: PropertyInput): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    if (id === null) {
      const out = await svc.createProperty(ctx, { input });
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await svc.updateProperty(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

export async function saveCost(id: number | null, input: CostInput): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    if (id === null) {
      const out = await svc.addCost(ctx, { input });
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await svc.updateCost(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

/* ---------------------------------------------------------------------------
   Accepting and dismissing a proposal.

   THE KEY AND THE KIND ARRIVE FROM A FORM, so neither is trusted: the Operation
   re-derives the proposal and refuses a kind it did not offer.
--------------------------------------------------------------------------- */

export async function acceptProposal(
  propertyId: number, key: string, kind: string,
): Promise<Result> {
  try {
    const out = await svc.acceptCostProposal(sessionContext(await currentScope()), { propertyId, key, kind });
    return { ok: true, message: out.message, id: out.id };
  } catch (e) {
    return fail(e);
  }
}

export async function acceptSeries(
  propertyId: number, key: string, kind: InstalmentKind,
): Promise<Result> {
  try {
    const out = await svc.acceptInstalmentSeries(sessionContext(await currentScope()), { propertyId, key, kind });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function dismissProposal(propertyId: number, key: string): Promise<Result> {
  try {
    return { ok: true, message: (await svc.dismissProposal(sessionContext(await currentScope()), { propertyId, key })).message };
  } catch (e) {
    return fail(e);
  }
}

export async function restoreProposal(propertyId: number, key: string): Promise<Result> {
  try {
    return { ok: true, message: (await svc.restoreProposal(sessionContext(await currentScope()), { propertyId, key })).message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeCost(id: number): Promise<Result> {
  try {
    return { ok: true, message: (await svc.removeCost(sessionContext(await currentScope()), { id })).message };
  } catch (e) {
    return fail(e);
  }
}

export async function saveValuation(input: ValuationInput): Promise<Result> {
  try {
    const out = await svc.saveValuation(sessionContext(await currentScope()), { input });
    return { ok: true, message: out.message, id: out.id };
  } catch (e) {
    return fail(e);
  }
}

/** Choose which estimate the property is carried at, or pass null for cost. */
export async function chooseValuation(
  propertyId: number, valuationId: number | null,
): Promise<Result> {
  try {
    return { ok: true, message: (await svc.chooseValuation(sessionContext(await currentScope()), { propertyId, valuationId })).message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeValuation(id: number): Promise<Result> {
  try {
    return { ok: true, message: (await svc.removeValuation(sessionContext(await currentScope()), { id })).message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeProperty(id: number): Promise<Result> {
  try {
    return { ok: true, message: (await svc.deleteProperty(sessionContext(await currentScope()), { id })).message };
  } catch (e) {
    return fail(e);
  }
}

/* ---------------------------------------------------------------------------
   Asking what a property is worth.

   A JOB NOW (khipu-private#254, ADR-0009): the model call is slow and outside the process, so
   this starts it and answers with the job's id. The screen polls
   `/internal/jobs/<id>`, which carries the result once it exists.

   NO THIRD WRITE PATH. Researching saves nothing; `saveResearchedValuation` goes
   through `recordValuation` like every other estimate, which forces
   `useForNetWorth` false — so a researched figure cannot become an asset value
   by arriving through a new door.

   THE ADDRESS IS A SEPARATE DECISION FROM THE QUESTION. It is sent only when
   `sendAddress` is true, and the promise on the button says so before it is
   pressed.
--------------------------------------------------------------------------- */

export type ValuationResearchStart =
  | { ok: true; jobId: string }
  | { ok: false; message: string };

export async function researchPropertyValue(
  propertyId: number, sendAddress: boolean,
): Promise<ValuationResearchStart> {
  try {
    const job = await svc.requestValuationResearch(sessionContext(await currentScope()), { propertyId, sendAddress });
    return { ok: true, jobId: job.id };
  } catch (e) {
    if (e instanceof JobBusy) return { ok: false, message: "A lookup for this property is already running." };
    return { ok: false, message: e instanceof Error ? e.message : "The lookup failed." };
  }
}

/**
 * Record a researched estimate — through the ordinary path, as `method: "model"`.
 *
 * The method is NOT taken from the client. A researched figure is a model
 * estimate whatever a form says, and `model` is inadmissible by construction.
 */
export async function saveResearchedValuation(
  propertyId: number, found: CheckedValuation,
): Promise<Result> {
  try {
    const out = await svc.saveResearchedValuation(sessionContext(await currentScope()), { propertyId, found });
    return { ok: true, message: out.message, id: out.id };
  } catch (e) {
    return fail(e);
  }
}
