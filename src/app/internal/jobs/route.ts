import { currentScope } from "@/lib/auth/current";
import { getJobFeed } from "@/services/jobs";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   The job list, as plain JSON.

   A POLL MUST NOT BE A SERVER ACTION. This was `getJobs()`, an action, and the
   symptom was a dev server that said "Compiling…" continuously and a save that
   took so long it was impossible to test.

   The cause is a property of server actions rather than anything wrong with the
   job code: an action's response ALWAYS carries the re-rendered RSC payload of
   the page that called it, because the router may need to update. So a status
   poll — the cheapest read in the app, a handful of rows — was re-rendering the
   entire dashboard on the server every time: portfolio performance, dividends,
   signals, advice, subscriptions. Measured from the browser it was 95.9 kB and
   roughly a second, EVERY 1.5 SECONDS while a sync was running, which leaves the
   dev server permanently busy and anything the reader actually clicks queued
   behind it.

   A route handler returns what it returns and nothing else. Same data, same
   scoping, no page render.

   THE COST IS REAL IN PRODUCTION TOO, just less visible — a second of server
   work and 96 kB per poll, for a list that is usually empty.

   khipu-private#247: IT READS THROUGH THE `getJobFeed` OPERATION, the one the public `GET
   /jobs` shares its sweep and its rows with, so the job panel and an agent cannot
   disagree about whether a sync is running. The route is still a route handler,
   and `currentScope()` is still called here: the session is this adapter's to
   resolve, and the Operation is handed what it resolved.
--------------------------------------------------------------------------- */

/** Never cached: the whole point is what is happening right now. */
export const dynamic = "force-dynamic";

export async function GET() {
  const scope = await currentScope();
  /* The Operation sweeps rows whose process died before it reads, so a phantom
     sync cannot sit on screen for ever, and names and de-duplicates them (one
     row per source; see `lib/job-label.ts`). */
  const jobs = await getJobFeed(sessionContext(scope), undefined);
  return Response.json(jobs, {
    headers: { "cache-control": "no-store" },
  });
}
