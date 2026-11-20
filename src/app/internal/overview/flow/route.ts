import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getMoneyFlow } from "@/services/overview";

/* ---------------------------------------------------------------------------
   One timeframe of the overview's money flow, as JSON. Read-only.

   A ROUTE HANDLER, NEVER A SERVER ACTION: an action's reply carries the
   re-rendered RSC payload of the calling page, so a timeframe picked through one
   would recompute the whole overview — its analyses are the slow part of it — to
   redraw four tiles and two charts (AGENTS.md § Performance, mistake 1). This
   returns the window and nothing else.

   THE QUERY IS THE PAGE'S OWN (`?period=` or `?from=&to=`), parsed by the
   Operation, so a link and a pick name a window the same way. Anything
   unreadable is the default window, never an error.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const query = Object.fromEntries(new URL(req.url).searchParams);
  const window = await getMoneyFlow(sessionContext(await currentScope()), { query });
  return Response.json(window, { headers: { "cache-control": "no-store" } });
}
