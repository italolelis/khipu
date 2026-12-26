import { revalidatePath } from "next/cache";
import { isoDay } from "@/lib/iso-day";
import { AGGREGATOR_ROUTE } from "@/domain/connections";
import type { Scope } from "@/lib/scope";
import type { JobBeat, JobOutcome } from "@/lib/jobs";
import { ingest, normaliseIban } from "@/lib/sources/importer";
import { readerOwnIbans } from "@/lib/sources/own-ibans";
import { recordHealthScore } from "@/lib/health-score-read";
import { aggregatorFor } from "@/lib/aggregators/registry";
import { AggregatorError, type PsuHeaders } from "@/lib/aggregators/types";
import { feedReport } from "@/lib/aggregators/feed-report";
import { guaranteedSince } from "@/lib/aggregators/window";
import { syncSummary } from "@/lib/sources/run";

/* ---------------------------------------------------------------------------
   PULL ONE BANK THROUGH THE AGGREGATOR (#82, spec #73 § Syncing, § Errors). The
   work of a sync job on the `aggregator` route, beside `pullSource` (`./run.ts`)
   for the `api` route, and shaped like it: `runJob` owns the heartbeat and the
   job row's end, so this returns an outcome or throws, and a failure is recorded
   on the Connection before it is thrown.

   THE IMPORTER STILL FILES IT. The Aggregator returns the same `FetchResult` a
   Source adapter does, so `ingest` is the one place that persists, categorises and
   keeps import idempotent: the same `(account, external id)` key means a re-sync
   of an overlapping window adds nothing, and a renewal, whose accounts arrive
   under the same IBANs, reattaches them rather than making new ones.

   THREE ENDINGS, AND ONLY ONE IS A FAULT (decision 4 for #82, ADR-0016):

     consent-ended   the Consent passed its date, was withdrawn at the bank, or the
                     bank closed it. The Connection is `expired` and the Consent
                     `expired` or `revoked`: an arrangement ending, which only the
                     reader can renew.
     rate-limited    the bank refused another fetch. REPORTED, NEVER RETRIED: the
                     Connection keeps its state and its detail says so, the job
                     fails with the same sentence, and nothing schedules another try.
     anything else   `error`, with the reason. A transport failure is here too: a
                     timeout is not a Consent ending.

   WHAT THE BANK SENT IS KEPT ON THE CONNECTION (`connections.feed`), and an
   account the Consent covers that this fetch did not return is NAMED, not
   removed: its rows stay, because a Consent that narrowed is not an account
   that closed (story 44).

   PSU HEADERS travel in, from the reader's own request (ADR-0017): a job never
   sees the request, so the caller put them in `SyncRequest`. Absent means a
   background fetch, which is what an API caller gets.
--------------------------------------------------------------------------- */


const ENDED_DETAIL = {
  expired: (validUntil: number) =>
    `Your permission at the bank ended on ${isoDay(validUntil)}. Renew it to sync again; everything imported is kept.`,
  revoked: () => "The permission was withdrawn at the bank. Connect it again to resume; everything imported is kept.",
  closed: () => "The bank closed this permission. Connect it again to resume; everything imported is kept.",
};

export const RATE_LIMITED_DETAIL =
  "Your bank refused another fetch for now (its limit on how often it may be read). Khipu does not retry on its own: press Sync again later.";

/** An account no longer returned, named by what the reader already calls it. */
export async function namesOfMissing(scope: Scope, sourceId: string, keys: string[]): Promise<string[]> {
  const stored = await scope.store.accounts.list();
  return keys.map((key) =>
    stored.find((a) => a.sourceKey === `${sourceId}-${key}`
      /* #84: an account keyed before ADR-0015 is found by its IBAN, as the importer finds it. */
      || (a.institution === sourceId && normaliseIban(a.externalId) === key))?.name ?? masked(key));
}

const masked = (key: string) => (key.length > 4 ? `the account ending ${key.slice(-4)}` : "an account");

export async function pullBank(
  scope: Scope, sourceId: string, since: string | undefined, beat: JobBeat, psu?: PsuHeaders,
): Promise<JobOutcome> {
  const consent = await scope.store.aggregator.consent(sourceId);
  const connection = await scope.store.connections.find(sourceId, AGGREGATOR_ROUTE);
  const name = connection?.label ?? sourceId;
  try {
    if (!connection || !consent) throw new Error("This bank is not connected. Connect it from Settings.");
    const aggregator = aggregatorFor(await scope.store.aggregator.application());

    /* THE DAYS A BANK WILL SERVE (`aggregators/window.ts`). The Aggregator caps the
       request itself; capping here too is so the import record states the window that
       was read, not the one the range picker asked for. */
    const from = guaranteedSince(isoDay(Date.now() / 1000), since);
    await beat({ phase: `Fetching from ${name}…` });
    const result = await aggregator.fetch(consent, { since: from, psu });

    await beat({ phase: "Filing what came back…", total: result.transactions.length });
    const sum = await ingest(scope, sourceId, result, { since: from, route: AGGREGATOR_ROUTE, ownIbans: await readerOwnIbans(scope, sourceId) });

    /* An account no longer returned is named by what the reader already calls it. */
    const missingNames = await namesOfMissing(scope, sourceId, result.missingAccounts);

    const warnings = result.warnings ?? [];
    const detail = [
      `Last sync: ${sum.inserted} new rows`
        + (warnings.length ? ` · ${warnings.length} thing${warnings.length === 1 ? "" : "s"} to check` : ""),
      ...(missingNames.length
        ? [`Not in this fetch: ${missingNames.join(", ")}. Kept with all its rows; the permission may have narrowed.`]
        : []),
    ].join(". ");
    const at = Math.floor(Date.now() / 1000);
    await scope.store.connections.patch(sourceId, {
      status: "connected", statusDetail: detail, lastSyncedAt: at,
      feed: JSON.stringify(feedReport(result, at, missingNames)),
    }, AGGREGATOR_ROUTE);

    await beat({ phase: "Updating the health score…", done: sum.inserted });
    await recordHealthScore(scope, "sync");
    return { message: syncSummary(sum.inserted, warnings.length + missingNames.length) };
  } catch (e) {
    await recordFailure(scope, sourceId, e, consent?.validUntil);
    throw e instanceof AggregatorError && e.kind === "rate-limited" ? new Error(RATE_LIMITED_DETAIL) : e;
  } finally {
    try {
      revalidatePath("/"); revalidatePath("/sources/connections"); revalidatePath("/transactions");
      revalidatePath("/accounts"); revalidatePath("/sources/import");
    } catch { /* nothing to revalidate outside a Next request */ }
  }
}

export async function recordFailure(scope: Scope, sourceId: string, e: unknown, validUntil: number | undefined): Promise<void> {
  if (e instanceof AggregatorError && e.kind === "consent-ended") {
    const ended = e.ended ?? "expired";
    await scope.store.aggregator.setConsentStatus(sourceId, ended === "revoked" ? "revoked" : "expired");
    await scope.store.connections.patch(sourceId, {
      status: "expired",
      statusDetail: ended === "expired" ? ENDED_DETAIL.expired(validUntil ?? Math.floor(Date.now() / 1000)) : ENDED_DETAIL[ended](),
    }, AGGREGATOR_ROUTE);
    return;
  }
  if (e instanceof AggregatorError && e.kind === "rate-limited") {
    /* The state is left as it was: the bank said "not now", not "broken". THE REFUSAL IS ALSO DATED, because
       it is the one evidence ADR-0016's condition 4 ("no rate-limit refusals for the length of the trial")
       rests on and nothing else keeps it: the detail above is overwritten by the next sync and the job
       row carries it only as a message. The last one is enough, since the condition asks for none. */
    await scope.store.connections.patch(sourceId, {
      statusDetail: RATE_LIMITED_DETAIL, rateLimitedAt: Math.floor(Date.now() / 1000),
    }, AGGREGATOR_ROUTE);
    return;
  }
  const detail = e instanceof AggregatorError && e.code && !e.message.includes(e.code)
    ? `${e.message} (${e.code})` : e instanceof Error ? e.message : "The sync failed.";
  await scope.store.connections.patch(sourceId, { status: "error", statusDetail: detail }, AGGREGATOR_ROUTE);
}
