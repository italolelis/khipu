import assert from "node:assert/strict";
import { test } from "node:test";
import { COOLDOWN_HOURS, refreshDecision, tradingDaysBehind } from "../freshness";

/* ---------------------------------------------------------------------------
   When the market data is old enough to go and get more.

   THIS FUNCTION EXISTS TO STOP TWO OPPOSITE FAILURES, and both are quiet.

   The first is the one the app shipped with: nothing ever triggers a price
   sync except a person pressing a button in Settings, so a portfolio silently
   values itself on last month's closes and every figure derived from them —
   the hero, the gain, the allocation — is confidently out of date with nothing
   on screen to say so.

   The second is what a naive fix does. "Newer than yesterday" looks right and
   loops for ever the first time a Monday is a public holiday: no close exists,
   the sync fetches nothing, the data is still "stale", and the next page load
   asks again. On a rate-limited provider that is a self-inflicted outage. The
   cooldown is the guard, and it is why the decision is one function rather
   than a boolean spread across a route handler.

   No clock and no database: `now` and `lastAttempt` are arguments, so every
   case below is a literal.
--------------------------------------------------------------------------- */

const at = (iso: string) => `${iso}T09:00:00.000Z`;

/** The common case: never attempted, so only staleness decides. */
const decide = (newest: string | null, now: string, lastAttempt: string | null = null) =>
  refreshDecision({ newest, now: at(now), lastAttempt });

test("NOTHING HELD YET IS ALWAYS DUE — a first run has nothing to be stale against", () => {
  const d = decide(null, "2026-08-05");
  assert.equal(d.due, true);
  assert.equal(d.why, "no-prices");
});

test("A WEEKEND IS NOT STALENESS. Friday's close is the freshest that exists", () => {
  /* The rule a naive "older than yesterday" gets wrong every Saturday, and the
     reason it matters is that being wrong here means a pointless sync twice
     every weekend, for ever, against somebody else's rate limit. */
  for (const day of ["2026-08-01", "2026-08-02", "2026-08-03"]) {   // Sat, Sun, Mon
    const d = decide("2026-07-31", day);                            // Friday's close
    assert.equal(d.due, false, `${day} treated Friday's close as stale`);
    assert.equal(d.why, "fresh");
    assert.equal(d.behind, 0);
  }
});

test("a trading day that has passed unfetched is stale, and says how far behind", () => {
  // Tuesday, holding only Friday's close: Monday traded and is missing.
  const d = decide("2026-07-31", "2026-08-04");
  assert.equal(d.due, true);
  assert.equal(d.why, "stale");
  assert.equal(d.behind, 1);

  // Two weeks later, still only Friday's: ten trading days, not fourteen days.
  const far = decide("2026-07-31", "2026-08-14");
  assert.equal(far.behind, 9);
});

test("TODAY'S CLOSE IS NEVER EXPECTED, because the day is not over", () => {
  /* Demanding it would make every weekday morning "stale" — a sync on every
     page load, all day, that can only fetch a close nobody has published. The
     freshest figure that can exist is the previous trading day's. */
  const d = decide("2026-08-04", "2026-08-05");   // Tue's close, on Wednesday
  assert.equal(d.due, false);
  assert.equal(d.expected, "2026-08-04");
});

test("A HOLIDAY MUST NOT BECOME A RETRY LOOP, and the cooldown is what stops it", () => {
  /* The failure this test exists for, spelled out: there is no holiday calendar
     here, so the Tuesday after a shut Monday looks exactly like the Tuesday
     after an unfetched one. The sync runs, fetches nothing because nothing
     exists, and the data is still "stale". Without a cooldown the next page
     load asks again, and the one after that.

     So an attempt counts even when it changed nothing. */
  const stale = { newest: "2026-07-31", now: at("2026-08-04") };

  const first = refreshDecision({ ...stale, lastAttempt: null });
  assert.equal(first.due, true);

  // The sync ran, found nothing, and the data is unchanged.
  const justTried = refreshDecision({
    ...stale, lastAttempt: "2026-08-04T08:59:00.000Z",
  });
  assert.equal(justTried.due, false);
  assert.equal(justTried.why, "cooling-off");

  // And it is a cooldown, not a lockout: it lets go once the window passes.
  const later = refreshDecision({
    newest: "2026-07-31",
    now: `2026-08-04T${String(9 + COOLDOWN_HOURS).padStart(2, "0")}:01:00.000Z`,
    lastAttempt: "2026-08-04T09:00:00.000Z",
  });
  assert.equal(later.due, true);
});

test("THE COOLDOWN COVERS AN EMPTY DATABASE TOO — the one real storm in this design", () => {
  /* This test previously asserted the opposite, and asserting it is what made
     the bug feel deliberate.

     The exemption was written for a new user whose first backfill failed. But
     `newest` is null for far more than that: a portfolio whose ISINs never
     resolve, a user holding only hand-entered positions with no ISIN, any
     provider outage. In every one of those the "first successful fetch" that
     was supposed to end the exemption never happens — so the exemption is
     permanent and every page load in every tab starts a full openFIGI and
     Yahoo pull. The cases the carve-out was for are exactly the cases it
     never escapes.

     One rule for every path. Sync in the app bar is the escape for a
     genuine new user, and a person pressing it is not a loop. */
  const d = refreshDecision({
    newest: null, now: at("2026-08-04"), lastAttempt: "2026-08-04T08:59:00.000Z",
  });
  assert.equal(d.due, false, "an empty database with a recent attempt must still wait");
  assert.equal(d.why, "cooling-off");

  // With no attempt on record it still runs — that is the backfill.
  const first = refreshDecision({ newest: null, now: at("2026-08-04"), lastAttempt: null });
  assert.equal(first.due, true);
  assert.equal(first.why, "no-prices");
});

test("fresh data is never re-fetched, however long ago it was last asked for", () => {
  const d = refreshDecision({
    newest: "2026-08-04", now: at("2026-08-05"), lastAttempt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(d.due, false);
  assert.equal(d.why, "fresh");
});

test("a close from the future is not treated as a deficit", () => {
  // Clock skew, or a provider stamping ahead. Nothing to fetch either way, and
  // a negative "behind" would render as "-2 trading days behind".
  const d = decide("2026-08-20", "2026-08-05");
  assert.equal(d.due, false);
  assert.equal(d.behind, 0);
});

test("the expected day is a weekday, whatever day it is asked on", () => {
  const days = ["2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04",
                "2026-08-05", "2026-08-06", "2026-08-07", "2026-08-08"];
  for (const day of days) {
    const { expected } = decide(null, day);
    const dow = new Date(`${expected}T00:00:00Z`).getUTCDay();
    assert.ok(dow >= 1 && dow <= 5, `${day} expected ${expected}, which is a weekend`);
    assert.ok(expected < day, `${day} expected ${expected}, which is not in the past`);
  }
});

test("THE HERO AND THE FETCHER AGREE ABOUT WHAT BEHIND MEANS", () => {
  /* `tradingDaysBehind` is what colours the hero and `refreshDecision` is what
     starts the sync. Two definitions of staleness on one screen is how a page
     comes to warn about data it refreshed a moment ago, so the hero's is the
     fetcher's, exported rather than re-derived. */
  const now = at("2026-08-05");
  for (const d of ["2026-07-31", "2026-08-03", "2026-08-04", "2026-08-20"]) {
    assert.equal(
      tradingDaysBehind(d, now),
      refreshDecision({ newest: d, now, lastAttempt: null }).behind,
      `${d} is described two ways`,
    );
  }
  // Nothing priced is not "behind"; it is a different state, and the caller
  // that colours a date has no date to colour.
  assert.equal(tradingDaysBehind(null, now), 0);
  assert.equal(tradingDaysBehind(undefined, now), 0);
});

test("A DAY BEHIND IS THE NORMAL RAGGED EDGE, and must not read as a fault", () => {
  /* The hero warns at two, not one, and this pins the boundary. These positions
     sit on several exchanges with several holiday calendars, so the oldest close
     in a portfolio is routinely a day behind the newest. An amber that is on
     almost every day is one the reader stops seeing. */
  assert.equal(tradingDaysBehind("2026-08-04", at("2026-08-05")), 0);  // yesterday: current
  assert.equal(tradingDaysBehind("2026-08-03", at("2026-08-05")), 1);  // ragged, not a fault
  assert.equal(tradingDaysBehind("2026-07-31", at("2026-08-05")), 2);  // a fetch has not run
});
