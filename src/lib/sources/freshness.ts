/* ---------------------------------------------------------------------------
   Which source to sync next, if any.

   THE APP HAD NO ANSWER AND NO WAY TO ASK, exactly as it had none for market
   data. There is no scheduler here, so a bank connection went a week without a
   pull while the settings page said "connected" and every cashflow figure
   quietly aged. It was found by reading the database, which is the wrong way to
   find it.

   The obvious fix is worse than the gap. "On page load, refresh whatever is
   stale" fires every configured bank at once, on a page somebody opens twenty
   times a day, and each run re-pulls a fixed ninety-day window whatever
   happened since the last one. Three decisions make that safe, and they are all
   here rather than spread across a route handler:

   ONE SOURCE PER DECISION, THE STALEST FIRST. Not all the due ones. With a
   handful of connections and normal use the queue drains itself — the next page
   load takes the next stalest — and no single moment has three rate-limited
   bank APIs open at once.

   A WINDOW THAT STARTS WHERE THE LAST ONE FINISHED. `lastSyncedAt` was recorded
   from the beginning and read only to render "last sync" on a card; it is the
   checkpoint, and using it turns a ninety-day pull into a few days. With an
   overlap, because a card payment can settle days after it happened and arrive
   carrying the EARLIER date — a window starting exactly at the last sync steps
   over it and never looks again. Re-reading a week is free: the import is
   idempotent on (account, external id), which is the invariant that makes the
   whole checkpoint idea safe rather than merely cheap.

   A BROKEN CONNECTION IS OUT OF THE RUNNING. A revoked API key will not
   un-revoke, and staleness is precisely what makes a dead connection look most
   deserving of a sync — so the health check comes before the staleness check,
   not after. Four failed authentications a day is somebody else's abuse log,
   and an error that never clears is one the reader learns to ignore. It comes
   back when a person reconnects or presses sync.
--------------------------------------------------------------------------- */

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * How long a successful sync satisfies a source, in hours.
 *
 * Six. Bank transactions settle over hours rather than minutes, so four
 * opportunities a day catches the morning's card payments by lunchtime; hourly
 * would be twenty-four pulls to learn the same thing.
 */
export const SYNC_CADENCE_HOURS = 6;

/**
 * How far back before the checkpoint to re-read, in days.
 *
 * Seven. Long enough to cover a card payment that settles late and lands with
 * an earlier date, short enough that a routine run is small. Costs nothing but
 * requests — the import cannot double-count.
 */
export const OVERLAP_DAYS = 7;

/**
 * The window for a source that has never synced, in days.
 *
 * Ninety, matching what the "recent" range in Settings already means. A first
 * AUTOMATIC pull should not be a full backfill nobody asked for; the explicit
 * ranges are still there for somebody who wants one.
 */
export const FIRST_RUN_DAYS = 90;

export type SyncCandidate = {
  sourceId: string;
  /** `connected`, `error`, `unconfigured`. Only the first is a candidate. */
  status: string;
  /** Epoch SECONDS, as the connections table stores it. Null: never synced. */
  lastSyncedAt: number | null;
};

export type SyncChoice = {
  sourceId: string;
  /** `YYYY-MM-DD` to fetch from — the checkpoint, less the overlap. */
  since: string;
  /**
   * How long it has been, for the job's own phase line. `null` when the source
   * has never synced — which is a different fact from "a very long time", and
   * `Infinity` would have serialised to `null` anyway while reading as a number
   * everywhere else.
   */
  staleHours: number | null;
};

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function chooseSync(candidates: SyncCandidate[], now: number): SyncChoice | null {
  let best: { c: SyncCandidate; staleMs: number } | null = null;

  for (const c of candidates) {
    // Health before staleness. A dead connection is the stalest thing here and
    // must not win on that account.
    if (c.status !== "connected") continue;

    /* Never synced is maximally stale. A stamp in the FUTURE — clock skew, or
       a database copied between machines — comes out negative, and the cadence
       test below rejects it for free: negative is less than six hours. An
       earlier version clamped it to zero first, which read as a guard and was
       dead code; a mutation test removing the clamp changed nothing, which is
       how it was found. */
    const staleMs = c.lastSyncedAt === null
      ? Number.POSITIVE_INFINITY
      : now - c.lastSyncedAt * 1000;
    if (staleMs < SYNC_CADENCE_HOURS * HOUR) continue;

    if (!best || staleMs > best.staleMs) best = { c, staleMs };
  }

  if (!best) return null;
  const { c, staleMs } = best;
  return {
    sourceId: c.sourceId,
    since: c.lastSyncedAt === null
      ? iso(now - FIRST_RUN_DAYS * DAY)
      : iso(c.lastSyncedAt * 1000 - OVERLAP_DAYS * DAY),
    staleHours: staleMs === Number.POSITIVE_INFINITY ? null : staleMs / HOUR,
  };
}
