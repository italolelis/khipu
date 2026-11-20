/* ---------------------------------------------------------------------------
   Is the market data old enough to go and get more?

   THE APP HAD NO ANSWER TO THIS AND NO WAY TO ASK. Everything needed to price a
   portfolio automatically was already here — securities derived from holdings,
   ISINs resolved through openFIGI and Yahoo, ECB rates, daily closes, and a
   revaluation pass that writes `marketValue` and stamps it `provider`. Nearly
   every position was already valued that way. The one thing missing was
   anything that ever RAN it: no scheduler, no job, no timer. A
   button in Settings, and otherwise the closes quietly aged while every figure
   derived from them kept its confident tone.

   So this is the rule, and it is a pure function of three arguments because
   both ways of getting it wrong are invisible:

   TOO STRICT AND IT NEVER STOPS. "Older than yesterday" is the obvious rule and
   it is wrong twice a week — Saturday and Sunday hold no closes, so every
   weekend becomes a sync that can only fetch what it already has. Worse, on the
   Tuesday after a public holiday there is genuinely no Monday close to find, the
   fetch changes nothing, the data is still "stale", and the next page load asks
   again. A loop against somebody else's rate limit, triggered by a bank holiday.

   TOO LOOSE AND IT NEVER FIRES, which is where the app started.

   Hence: the freshest close that can exist is the previous WEEKDAY — never
   today, because the day is not over — and an attempt counts even when it
   changed nothing, so a holiday costs one wasted fetch rather than an endless
   series of them.

   NO HOLIDAY CALENDAR, deliberately. Exchange calendars differ per venue, this
   portfolio spans several, and being wrong about one Monday a year costs a
   single redundant request that the cooldown already absorbs. A calendar would
   be a dependency, a maintenance burden and a new way to be wrong.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;

/**
 * How long an attempt suppresses the next one, in hours.
 *
 * Four. Long enough that a holiday costs one fetch rather than one per page
 * load; short enough that a sync which failed on a network blip is retried the
 * same day rather than tomorrow.
 */
export const COOLDOWN_HOURS = 4;

export type RefreshDecision = {
  due: boolean;
  why: "no-prices" | "stale" | "fresh" | "cooling-off";
  /** The newest close that could exist by now, `YYYY-MM-DD`. */
  expected: string;
  /** Trading days between what is held and what could be held. Never negative. */
  behind: number;
};

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const isWeekend = (t: number) => {
  const d = new Date(t).getUTCDay();
  return d === 0 || d === 6;
};

/** The most recent weekday strictly before `now`. */
export function lastCompletedTradingDay(now: string): string {
  let t = Date.parse(now.slice(0, 10)) - DAY;
  while (isWeekend(t)) t -= DAY;
  return iso(t);
}

/** Weekdays after `from` up to and including `to`. Zero when `from >= to`. */
export function weekdaysBetween(from: string, to: string): number {
  let n = 0;
  for (let t = Date.parse(from) + DAY; t <= Date.parse(to); t += DAY) {
    if (!isWeekend(t)) n++;
  }
  return n;
}

/**
 * How many trading days behind a given close is, right now.
 *
 * Shared with the hero so the screen and the fetcher cannot disagree about what
 * "out of date" means — two definitions of staleness is how a page comes to
 * show a warning about data it has just refreshed.
 */
export function tradingDaysBehind(date: string | null | undefined, now: string): number {
  if (!date) return 0;
  return weekdaysBetween(date, lastCompletedTradingDay(now));
}

export function refreshDecision(input: {
  /** Newest close held, `YYYY-MM-DD`, or null when there are none at all. */
  newest: string | null;
  /** Now, as an ISO timestamp. An argument so this stays testable. */
  now: string;
  /** When a refresh was last ATTEMPTED — success or not. See the cooldown. */
  lastAttempt: string | null;
}): RefreshDecision {
  const expected = lastCompletedTradingDay(input.now);

  const behind = input.newest ? weekdaysBetween(input.newest, expected) : 0;
  if (input.newest && behind <= 0) return { due: false, why: "fresh", expected, behind: 0 };

  /* THE COOLDOWN COVERS THE EMPTY CASE TOO, and the first version of this
     exempted it — which was the one genuine storm in the design.

     The reasoning for the exemption sounded right: a new user with a failed
     first attempt should not wait four hours in front of an unpriced portfolio,
     and "the first successful fetch moves this branch permanently". It does —
     but only when a fetch succeeds. `newest` is also null for a portfolio whose
     ISINs never resolve, for one holding nothing but hand-entered positions
     with no ISIN at all, and for any provider outage. In every one of those the
     branch NEVER moves, so every page load in every tab started a full openFIGI
     and Yahoo pull, for ever. The escape hatch was missing exactly where it was
     needed.

     One rule for every path, therefore. A first run that fails is retried in
     four hours, or immediately by Sync in the app bar, which is a person
     asking and is not rate-limited by this. */
  if (input.lastAttempt) {
    const since = Date.parse(input.now) - Date.parse(input.lastAttempt);
    if (since < COOLDOWN_HOURS * 3_600_000) {
      return { due: false, why: "cooling-off", expected, behind };
    }
  }

  if (!input.newest) return { due: true, why: "no-prices", expected, behind: 0 };
  return { due: true, why: "stale", expected, behind };
}
