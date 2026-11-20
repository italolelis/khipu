import { currentScope } from "@/lib/auth/current";
import { considerSync } from "@/services/sources";
import { systemContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   "Consider syncing a source." The server picks which one, or none.

   THE SAME SHAPE AS `/internal/prices/refresh`, and for the same reason: nothing in
   this app ever started a sync by itself. A bank connection went a week without
   a pull while the settings page said "connected", every cashflow figure aged,
   and the only way to notice was to read the database. There is no scheduler in
   a self-hosted Next app, so the trigger is the browser saying "consider it"
   once per page load, and every decision lives in `considerSync`
   (src/services/sources.ts) — the stalest due source, one per call, the daily
   health snapshot, and a job claimed through the same Operation an agent's
   `POST /syncs` claims. This file resolves the session and reports. The Actor
   is SYSTEM: the app asked, and nobody pressed anything.

   A ROUTE HANDLER, NEVER A SERVER ACTION. An action's reply always carries the
   re-rendered RSC payload of the calling page — measured at 95.9 kB and about a
   second for this dashboard — so a call on every page load would double the
   cost of every page load. Same argument as `/internal/jobs`.

   THE WORK IS NOT AWAITED. The Operation answers when the job is claimed and the
   pull reports into a job row the app bar is already polling. A bank sync is
   seconds to minutes; inside the render it would be the render.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function POST() {
  /* Off during tests, like the price refresh. This suite runs against the real
     database locally, and every navigation asks — without this, a test run
     would pull real bank data over a real API on somebody's real account. */
  if (process.env.KHIPU_NO_AUTO_SYNC === "1") {
    return Response.json({ started: false, why: "disabled" }, { headers: NO_STORE });
  }

  const scope = await currentScope();
  const out = await considerSync(systemContext(scope));
  return Response.json(out, { headers: NO_STORE });
}
