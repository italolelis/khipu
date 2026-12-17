/* ---------------------------------------------------------------------------
   THE DAYS A BANK WILL SERVE THROUGH AN AGGREGATOR. PURE: no store, no network.

   ADR-0016: most banks give their full history for about an hour after consent,
   and NINETY DAYS after that. Ninety days counts today, so the earliest day a
   bank guarantees is today minus 89. Asking for one day more is not answered
   with ninety days: Enable Banking refuses the whole request with
   WRONG_TRANSACTIONS_PERIOD, and the sync fails with no rows at all.

   That is what shipped. `sinceFor("recent")` is "today minus 90 days", which is
   a 91-day window, and every Sync press on an ING connection was refused. The
   comparison (`comparison.ts`) had already capped its own window at 90 days;
   the ordinary pull had not, so the rule now lives here and both read it.

   A whole day in UTC, as everywhere else a Route's days are counted.
--------------------------------------------------------------------------- */

/** What a bank guarantees after the hour in which many give more (ADR-0016). */
export const GUARANTEED_DAYS = 90;

const DAY_MS = 86_400_000;

/** The earliest day a bank guarantees: `today` minus 89, so the window is 90 days with today in it. */
export function earliestGuaranteed(today: string): string {
  const day = Math.floor(Date.parse(`${today}T00:00:00Z`) / DAY_MS);
  return new Date((day - (GUARANTEED_DAYS - 1)) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A sync's lower bound, moved forward to the earliest guaranteed day when it
 * asks for more. `undefined` stays `undefined`: no lower bound is the vendor's
 * "longest", which returns whatever the bank has and never refuses for the window.
 */
export function guaranteedSince(today: string, since: string | undefined): string | undefined {
  if (since === undefined) return undefined;
  const earliest = earliestGuaranteed(today);
  return since > earliest ? since : earliest;
}
