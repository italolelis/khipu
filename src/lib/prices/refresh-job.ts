import type { Scope } from "@/lib/scope";
import type { JobBeat, JobOutcome } from "@/lib/jobs";
import { syncPrices } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   Start a price refresh as a job, and run it in the background.

   ONE STARTER, AND IT IS NOT HERE. khipu-private#258: the route's own `startPriceRefresh`
   was a second way to claim and launch this job, beside `requestPriceRefresh`.
   Every start now goes through that Operation (`services/jobs.ts`); this file
   is the kind, the phase and the runner. `jobs.start` is the single-flight
   lock: a second pull against a rate-limited provider only slows the first.
--------------------------------------------------------------------------- */

/** The job's `kind`, and the phase a refresh opens with. One name, so every starter agrees. */
export const PRICE_JOB_KIND = "prices";
export const PRICE_JOB_PHASE = "Checking market data…";

/** What `GET /jobs/{id}/result` returns for a finished price refresh. */
export type PriceRefreshResult = {
  positionsRevalued: number;
  newlyResolved: number;
  withoutPriceSource: number;
  /** Positions whose manual value the feed disagrees with, by name. */
  conflicts: string[];
};

/**
 * The fetch itself, reporting into the job row rather than into a response. The
 * heartbeat that keeps a long pull from being swept as dead is `jobs.runJob`'s;
 * `syncPrices` reports no progress, so there is nothing finer to beat here.
 */
export async function refreshPrices(
  scope: Scope, _beat?: JobBeat,
): Promise<JobOutcome & { result: PriceRefreshResult }> {
  const r = await syncPrices(scope);

  /* WHAT IT COULD NOT DO IS PART OF THE RESULT. An instrument with no
     resolvable ticker never gets a price and so keeps showing as cost basis;
     reporting only the successes would leave the reader waiting for a number
     that is never coming. And a manual value the feed disagrees with is named,
     which the Settings button used to say and a count alone would not. */
  /* NOT "1,326 closes". That is how much was fetched, which is a fact about
     the provider; what the reader wants is what it did to their positions. */
  const parts = [`${r.holdingsValued} positions revalued`];
  if (r.resolved) parts.unshift(`${r.resolved} newly resolved`);
  if (r.unresolved.length) parts.push(`${r.unresolved.length} without a price source`);
  if (r.conflicts.length) {
    const c = r.conflicts[0]!;
    parts.push(`${r.conflicts.length} to check — ${c.name}: your value differs from the feed's`);
  }
  return {
    message: parts.join(" · "),
    result: {
      positionsRevalued: r.holdingsValued,
      newlyResolved: r.resolved,
      withoutPriceSource: r.unresolved.length,
      conflicts: r.conflicts.map((c) => c.name),
    },
  };
}
