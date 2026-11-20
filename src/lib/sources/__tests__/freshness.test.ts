import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseSync, FIRST_RUN_DAYS, OVERLAP_DAYS, SYNC_CADENCE_HOURS,
} from "../freshness";

/* ---------------------------------------------------------------------------
   Which source to sync next, if any.

   THREE FAILURES THIS EXISTS TO PREVENT, and the app has shipped all three.

   1. NOTHING EVER SYNCS. There is no scheduler here, so a connection went a
      week without a pull while the settings page said "connected" and every
      cashflow figure quietly aged. Discovered by reading the database, not by
      using the app.
   2. EVERYTHING SYNCS AT ONCE, EVERY TIME. The obvious fix — "on page load,
      refresh what is stale" — fires every configured bank simultaneously, on a
      page a person may open twenty times a day, each run re-pulling a fixed
      ninety-day window regardless of when it last succeeded.
   3. A DEAD CREDENTIAL IS HAMMERED. An API key that has been revoked will not
      un-revoke. Retrying it four times a day is a failed authentication attempt
      four times a day in somebody's abuse log, and it teaches the reader to
      ignore an error that will never clear itself.

   So: at most ONE source per decision, the stalest first, and a connection that
   has failed is out of the running until a person intervenes.
--------------------------------------------------------------------------- */

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.parse("2026-08-02T12:00:00.000Z");

/** Epoch SECONDS, which is what the connections table stores. */
const agoSec = (ms: number) => Math.floor((NOW - ms) / 1000);

const source = (
  sourceId: string, lastSyncedAt: number | null, status = "connected",
) => ({ sourceId, status, lastSyncedAt });

test("nothing configured is nothing to do", () => {
  assert.equal(chooseSync([], NOW), null);
});

test("a source synced within the cadence is left alone", () => {
  const just = chooseSync([source("bunq", agoSec(1 * HOUR))], NOW);
  assert.equal(just, null);

  // And the boundary is where it says it is.
  const under = chooseSync([source("bunq", agoSec(SYNC_CADENCE_HOURS * HOUR - 60_000))], NOW);
  assert.equal(under, null);
  const over = chooseSync([source("bunq", agoSec(SYNC_CADENCE_HOURS * HOUR + 60_000))], NOW);
  assert.equal(over?.sourceId, "bunq");
});

test("A FAILED CONNECTION IS NEVER CHOSEN, however stale it has become", () => {
  /* The rule that stops a revoked key being retried for ever. Staleness is
     exactly what makes a broken connection look most deserving of a sync, so
     this has to be checked before staleness, not after. */
  const chosen = chooseSync([source("bunq", agoSec(30 * DAY), "error")], NOW);
  assert.equal(chosen, null);

  // Even beside a healthy one that is less stale, it does not jump the queue.
  const both = chooseSync([
    source("bunq", agoSec(30 * DAY), "error"),
    source("trading212", agoSec(2 * DAY)),
  ], NOW);
  assert.equal(both?.sourceId, "trading212");
});

test("a source that is not connected at all is not a sync candidate", () => {
  assert.equal(chooseSync([source("bunq", null, "unconfigured")], NOW), null);
});

test("ONE SOURCE PER DECISION, and it is the stalest", () => {
  /* "I do not want to sync everything every time." Three due banks on one page
     load is three simultaneous pulls against three rate-limited APIs, and the
     job list becomes three spinners where one would do. The queue drains
     itself: the next page load picks the next stalest. */
  const chosen = chooseSync([
    source("trading212", agoSec(2 * DAY)),
    source("bunq", agoSec(7 * DAY)),
    source("other", agoSec(3 * DAY)),
  ], NOW);
  assert.equal(chosen?.sourceId, "bunq");
  assert.equal(Math.round(chosen!.staleHours!), 7 * 24);
});

test("never synced sorts ahead of everything, and gets the first-run window", () => {
  const chosen = chooseSync([
    source("bunq", agoSec(9 * DAY)),
    source("fresh-connection", null),
  ], NOW);
  assert.equal(chosen?.sourceId, "fresh-connection");
  // Never synced is not "a very long time"; the phase line must not claim one.
  assert.equal(chosen!.staleHours, null);
  // Ninety days, not all of history: a first automatic pull should not be a
  // backfill nobody asked for. The explicit ranges in Settings still exist.
  assert.equal(chosen!.since, new Date(NOW - FIRST_RUN_DAYS * DAY).toISOString().slice(0, 10));
});

test("THE WINDOW IS A CHECKPOINT WITH AN OVERLAP, not a fixed ninety days", () => {
  /* What the app did before: every sync fetched the last ninety days whatever
     had happened since the previous one. Idempotent import meant no double
     counting, so it was waste rather than wrongness — ninety days of somebody
     else's API, four times a day, to learn about yesterday.

     THE OVERLAP IS NOT OPTIONAL THOUGH. A card payment can settle days after
     it was made and lands with the EARLIER date, so a window starting exactly
     at the last sync would step straight over it and never look again. The
     buffer is what makes the checkpoint safe, and re-reading a week costs
     nothing because the import is idempotent on (account, external id). */
  const chosen = chooseSync([source("bunq", agoSec(8 * DAY))], NOW);
  const lastSync = NOW - 8 * DAY;
  assert.equal(chosen!.since, new Date(lastSync - OVERLAP_DAYS * DAY).toISOString().slice(0, 10));
  // Strictly before the last sync — that is the whole point of the buffer.
  assert.ok(chosen!.since < new Date(lastSync).toISOString().slice(0, 10));
});

test("a last-sync stamp in the future does not trigger a sync", () => {
  /* Clock skew, or a database copied between machines. Nothing to fetch, and
     the cadence test rejects it without a special case — a negative staleness
     is comfortably less than six hours. Worth pinning even though no branch is
     dedicated to it: the obvious "fix" is to clamp the value to zero, which
     would make every skewed stamp maximally stale rather than not stale, and
     that IS a sync on every page load. */
  assert.equal(chooseSync([source("bunq", agoSec(-2 * DAY))], NOW), null);
  // And it must not out-rank a genuinely stale one by sorting as a big number.
  const beside = chooseSync([
    source("skewed", agoSec(-2 * DAY)),
    source("real", agoSec(9 * DAY)),
  ], NOW);
  assert.equal(beside?.sourceId, "real");
});
