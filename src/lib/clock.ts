/* ---------------------------------------------------------------------------
   TODAY, AS THE SERVER READS IT: an ISO date in UTC.

   Its own module because the date is nobody's domain. It lived in
   `subscriptions/cadence.ts`, so the Tax service imported the subscriptions
   feature to learn what day it was, and a change to how a billing cycle is
   counted was one edit away from moving every Tax year. `cadence.ts` re-exports
   it, so its existing callers are unchanged.
--------------------------------------------------------------------------- */

export const today = (): string => new Date().toISOString().slice(0, 10);

/** Unix seconds now: the unit credentials, cutoffs and sessions are stamped in. */
export const nowSeconds = (): number => Math.floor(Date.now() / 1000);
