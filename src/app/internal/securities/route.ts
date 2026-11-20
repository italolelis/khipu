import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getSecurities } from "@/services/prices";

/* ---------------------------------------------------------------------------
   The instrument table, fetched by the panel that draws it.

   IT WAS 59 MS OF A 350 MS CONFIGURATION PAGE, AND THEN 24 MS OF A 47 MS ONE.
   `listSecurities` asked for a last close and a stored-day count per security —
   240 statements for 120 instruments — until `Prices.summaries` made it one
   grouped read; what is left is a `count(*)` over 202,307 closes, which is
   cheap for what it is and still the largest thing on a page that is meant to
   be configuration (issue 188).

   THE PANEL IS THE ONLY THING THAT KNOWS. `/settings` mounts one panel and the
   hash naming it never reaches the server, so the page cannot decline this read
   on its own — but `MarketDataCard` exists only once the reader has opened
   Providers, and its mount is that decision.

   THE HINT DID NOT COME WITH IT. "123/125 matched" sits beside the panel
   heading, is rendered by the page, and must be right for whichever reading
   turns out to be active — so it is counted from the instrument table alone by
   `securityCoverage`, at about a millisecond, rather than from these rows.

   A ROUTE HANDLER AND NOT THE ACTION IT WRAPS: an action's reply carries the
   re-rendered RSC payload of the calling page, so fetching this through one
   would re-render the settings page to fill in a table on it. `getSecurities`
   stays the single projection — the settings table and this endpoint cannot
   drift into two shapes of the same row.
--------------------------------------------------------------------------- */

/** Never cached: prices move, and a symbol correction must show immediately. */
export const dynamic = "force-dynamic";

export async function GET() {
  const scope = await currentScope();
  const { securities } = await getSecurities(sessionContext(scope), undefined);
  return Response.json({ securities }, {
    headers: { "cache-control": "no-store" },
  });
}
