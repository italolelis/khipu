import { currentScope } from "@/lib/auth/current";
import { systemContext } from "@/services/operation";
import { considerPriceRefresh } from "@/services/prices";

/* ---------------------------------------------------------------------------
   "Consider refreshing the prices." The server decides whether to.

   THE CLIENT DOES NOT OWN THE RULE. The browser knows nothing about which
   closes exist, when one was last attempted, or whether a sync is already
   running, and a client that decided any of those would have to be told on a
   timer, which is how this app once acquired an exponential request storm. The
   caller says only "consider it", once per page load; every guard lives in
   `considerPriceRefresh` (src/services/prices.ts), and the job it starts is
   the one `POST /price-refreshes` starts, through the same Operation (khipu-private#258).

   THE SERVER ALSO ASKS ITSELF, on a timer (`services/price-schedule.ts`), for a
   reader who loads no page. Same function, same cooldown.

   THE ACTOR IS SYSTEM: nobody pressed anything. An automatic pull against a
   rate-limited provider is the app acting on its own behalf, and the audit row
   should say so rather than claim the reader asked.

   A ROUTE HANDLER, NEVER A SERVER ACTION. An action's response carries the
   re-rendered RSC payload of the calling page (measured at 95.9 kB and about a
   second for this dashboard); fired on every page load that doubles the cost
   of every page load. This returns a few bytes of JSON. The work is not
   awaited: the sync reports into a job row the app bar already polls.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function POST() {
  /* The test suite turns the automatic pull off rather than rely on the data
     happening to be fresh on the day it runs. Sync in the app bar still works. */
  if (process.env.KHIPU_NO_AUTO_PRICES === "1") {
    return Response.json({ started: false, why: "disabled" }, { headers: NO_STORE });
  }
  const outcome = await considerPriceRefresh(systemContext(await currentScope()));
  return Response.json(outcome, { headers: NO_STORE });
}
