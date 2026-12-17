import { memo } from "@/lib/cache";
import type { Scope } from "@/lib/scope";
import { AGGREGATOR_ROUTE, importingConnections } from "@/domain/connections";
import { getFinanceData } from "@/db/queries";
import { getProfile } from "@/lib/profile";
import { getAdapter, institutionLabel } from "@/lib/sources/registry";
import { baseline, dataGaps, type Baseline, type DataGap, type SourceSync } from "@/lib/baseline";

/* ---------------------------------------------------------------------------
   `lib/baseline.ts`, fed from the database — once per request.

   THREE CALLERS, ONE READ. The overview, the findings engine and Net worth all
   measure against the same closed months, and the findings run inside the
   overview's own render; memoised on the request, as `lib/cache.ts` does for
   every derived analysis here, so the second and third caller join the first.
   The only new I/O is `connections.listAll()` — a handful of rows on an index —
   because `getFinanceData` and the profile are already memoised and already
   read by everything that calls this.

   API SOURCES AND BANK CONNECTIONS. A connection row also exists for OpenRouter, which is a
   model provider and feeds no figure; and a file source has no sync to be
   behind. `getAdapter(...).kind === "api"` is the test rather than a list here,
   so a new bank adapter counts the day it is registered; a bank connection
   through the Aggregator counts without one.
--------------------------------------------------------------------------- */

export type BaselineRead = { baseline: Baseline; gaps: DataGap[] };

/** Months of periods read: a year of closed ones plus the slack above. */
export const YEAR_WINDOW = 15;

export async function sourceSyncsFor(scope: Scope): Promise<SourceSync[]> {
  const connections = await scope.store.connections.listAll();
  /* EVERY ROUTE, ONCE PER SOURCE (story 39): a bank read through the reader's own application holds a month
     open and can be named "gone quiet" like an API source. A retired API Route never syncs again (#86), so its
     last sync would age into a false "gone quiet"; `importingConnections` drops it and counts bunq through its
     bank row from then on. */
  return importingConnections(connections).flatMap((c) => {
    const adapter = getAdapter(c.sourceId);
    /* An API row also exists for OpenRouter, a model provider that feeds no figure; a bank row needs no adapter. */
    if (c.route === AGGREGATOR_ROUTE ? false : (!adapter || adapter.kind !== "api")) return [];
    if (c.status === "unconfigured") return [];
    return [{
      sourceId: c.sourceId, name: adapter?.name ?? c.label ?? institutionLabel(c.sourceId),
      lastSyncedAt: c.lastSyncedAt, failing: c.status === "error",
    }];
  });
}

export function baselineFor(scope: Scope): Promise<BaselineRead> {
  return memo(`baseline:${scope.userId}`, async () => {
    const [d, profile, sources] = await Promise.all([
      /* Fifteen months, so a year of CLOSED ones fits after the running month
         and any a broken source holds open. The rollup is memoised once per
         request; a window is a view of it, not a second read. */
      getFinanceData(scope, { periods: YEAR_WINDOW }), getProfile(scope), sourceSyncsFor(scope),
    ]);
    const now = Date.now();
    return {
      baseline: baseline(d.periods, {
        today: new Date(now).toISOString().slice(0, 10), sources, prefs: profile.preferences,
      }),
      gaps: dataGaps(sources, now),
    };
  });
}
