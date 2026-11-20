import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getLivePrices, parseLiveRange, PriceFeedUnavailable, RANGE_KEYS } from "@/services/prices";

/* ---------------------------------------------------------------------------
   Today's session for the securities this reader holds. Read-only.

   THROUGH THE SERVER, UNLIKE THE COINS, because Yahoo answers no cross-origin
   request — measured: no `access-control-allow-origin` on its chart or spark
   endpoints — so a browser cannot ask it directly the way it asks the crypto
   feed. The cost of that is this route; what it buys is that the reader's
   holdings never leave the server, only symbol lists do.

   A ROUTE HANDLER, NEVER A SERVER ACTION, because the Today reading POLLS it.
   AGENTS.md § Performance, mistake 1: an action's reply carries the re-rendered
   RSC payload of the calling page, so a poll through one re-renders the whole
   dashboard every tick. This returns JSON and nothing else.

   IT TAKES NO SYMBOLS. A route that fetched whatever it was asked for would be
   an open proxy onto a throttled endpoint; this one prices exactly what the
   scoped reader holds, and its only argument is the range.

   THE WORK IS `getLivePrices` (services/prices.ts) SINCE khipu-private#251, with its feed
   cache, its quote-currency memory and its thirty-second TTL, and `GET
   /live-prices` reads the same Operation. This file is only the transport: the
   range is refused before any work, and a feed that did not answer is a 502 the
   Today reading keeps its last drawing through.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  /* REFUSED BEFORE ANY WORK. An unknown range is the caller's mistake, not a
     Day: answering it with one would let a typo read as a correct chart. */
  const range = parseLiveRange(new URL(req.url).searchParams.get("range"));
  if (!range) {
    return Response.json(
      { error: `range must be one of ${RANGE_KEYS.join(", ")}` },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const scope = await currentScope();
  try {
    return Response.json(await getLivePrices(sessionContext(scope), { range }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (e) {
    if (e instanceof PriceFeedUnavailable) {
      return Response.json({ error: e.message }, { status: 502, headers: { "cache-control": "no-store" } });
    }
    throw e;
  }
}
