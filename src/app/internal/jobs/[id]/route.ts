import { currentScope } from "@/lib/auth/current";
import { getJob, getJobResult } from "@/services/jobs";
import { OperationNotFound, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   ONE JOB AND, ONCE IT HAS ONE, ITS RESULT, as plain JSON (khipu-private#254).

   FOR A SCREEN THAT STARTED A JOB AND WAITS ON THAT JOB, as opposed to the app
   bar's feed (`../route.ts`), which lists every job. The property valuation
   lookup is the first: the action starts it and answers with an id, and the
   panel polls here. A route handler and not a server action for the reason the
   feed's header gives — an action's reply re-renders the page that called it on
   every tick.

   The Operations are the ones `GET /jobs/{id}` and `/jobs/{id}/result` call, so
   the screen and an agent read the same row. An id that is not the reader's is a
   404, indistinguishable from one that never existed.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = sessionContext(await currentScope());
  try {
    const job = await getJob(ctx, { id });
    const result = job.hasResult ? (await getJobResult(ctx, { id })).result : null;
    return Response.json({ job, result }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof OperationNotFound) return Response.json({ error: e.message }, { status: 404 });
    throw e;
  }
}
