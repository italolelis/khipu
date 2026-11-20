import { revalidatePath } from "next/cache";
import type { Scope } from "@/lib/scope";
import type { JobBeat, JobOutcome } from "@/lib/jobs";
import { getAdapter } from "@/lib/sources/registry";
import { isApiAdapter } from "@/lib/sources/types";
import { getCredentials, markSynced, setStatus } from "@/lib/sources/credentials";
import { ingest } from "@/lib/sources/importer";
import { refreshAdviceAfterSync } from "@/lib/ai/advice";

/**
 * Pull one source and say how it went. THE WORK OF A SYNC JOB, and nothing else:
 * `runJob` (src/lib/jobs.ts) owns the heartbeat, the job row's end state and the
 * rule that a throw becomes a `failed` job, so this returns an outcome or throws.
 *
 * NOT AN ACTION. It began as a module-private function in a `"use server"` file,
 * the one place a route handler cannot reach, and was lifted out so the automatic
 * trigger could call it; it is still not in one.
 *
 * IT USED TO BE `runSourceSync`, which owned all of that itself, taking a job id
 * and finishing the row. Two copies of "beat, then finish, then catch" is how the
 * sync path went without a heartbeat for a release while the price refresh had
 * one; `defineJobOperation` (src/services/jobs.ts) makes the shared copy the only
 * one, and a sync is now one more `work` function handed to it (khipu-private#248).
 *
 * `from` IS A DATE, NOT A NAMED RANGE. The button in Settings offers "recent",
 * "this year", "everything"; the automatic caller has a checkpoint and an
 * overlap and wants neither of those words. Both resolve to a date before they
 * get here, which also means this function has no opinion about which is which.
 *
 * A FAILURE IS RECORDED ON THE CONNECTION AND THEN THROWN. `chooseSync` will not
 * pick a connection that is not `connected`, so a revoked key is reported once and
 * left alone until somebody reconnects or presses sync.
 */
export async function pullSource(
  scope: Scope, sourceId: string, from: string | undefined, beat: JobBeat,
): Promise<JobOutcome> {
  const adapter = getAdapter(sourceId);
  if (!adapter || !isApiAdapter(adapter)) throw new Error("The source went away before the sync started.");

  try {
    /* INSIDE THE TRY. `getCredentials` throws when the stored ciphertext cannot
       be decrypted — a rotated key, a restored database — and a throw outside
       the try would leave the connection reading "connected" over a key that
       will never open again. */
    const creds = await getCredentials(scope, sourceId);
    if (!creds) throw new Error("No credentials stored for this source.");

    await beat({ phase: `Fetching from ${adapter.name}…` });
    const result = await adapter.fetch(creds, { since: from });

    await beat({ phase: "Filing what came back…", total: result.transactions.length });
    const sum = await ingest(scope, sourceId, result, { since: from });
    await markSynced(scope, sourceId);

    /* WHAT THE ADAPTER COULD NOT DO TRAVELS WITH THE RESULT.
       An adapter can succeed and still have missed something — Trading 212
       folds a failed dividend page into `warnings` and returns normally — and
       this reported only the rows it filed. So a truncated history landed as
       "connected · 40 new rows", the checkpoint advanced past the gap, and the
       overlap re-read it for a week before the hole became permanent. A gap in
       the data and a gap in the finances are different facts; a screen that
       cannot tell them apart has to say so. */
    const warnings = result.warnings ?? [];
    const detail = `Last sync: ${sum.inserted} new rows`
      + (warnings.length ? ` · ${warnings.length} thing${warnings.length === 1 ? "" : "s"} to check` : "");
    await setStatus(scope, sourceId, "connected", detail);

    await beat({ phase: "Rethinking the plan…", done: sum.inserted });
    await refreshAdviceAfterSync(scope);

    /* SHORT, BECAUSE IT REPEATS. The row already names the source, and the
       first warning used to be printed in full on every run — Trading 212's
       standing "the key lacks the account scope" once per sync, four times in
       one feed. The warnings themselves are kept with the import, listed in
       full on the Import page; the feed says how many and where. */
    return { message: syncSummary(sum.inserted, warnings.length) };
  } catch (e) {
    await setStatus(scope, sourceId, "error", e instanceof Error ? e.message : "The sync failed.");
    throw e;
  } finally {
    /* `/accounts` AND `/import` AS WELL, because both of the surfaces a sync writes
       to left Settings in the same change: balances and last-activity, and the
       `imports` row that is the one durable record of what the run warned about.
       A revalidation that cannot run (a pull started outside a request, as the
       tests do) must not turn a finished pull into a failed job. */
    try {
      revalidatePath("/"); revalidatePath("/settings"); revalidatePath("/transactions");
      revalidatePath("/accounts"); revalidatePath("/import");
    } catch { /* nothing to revalidate outside a Next request */ }
  }
}

/** One line for the sync feed: what changed, and whether anything needs a look. */
export function syncSummary(inserted: number, warnings: number): string {
  const rows = inserted === 0 ? "Up to date" : `${inserted} new ${inserted === 1 ? "row" : "rows"}`;
  return warnings ? `${rows} · ${warnings} to check under Import` : rows;
}
