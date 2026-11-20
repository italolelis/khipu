import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getRuleDrift } from "@/services/rules";

/* ---------------------------------------------------------------------------
   How many transactions the ruleset would move, asked for by the panel that
   shows it.

   IT WAS 202 MS OF A 350 MS CONFIGURATION PAGE. `/settings` mounts one panel at
   a time — the hash says which, and `SettingsShell` renders only that one — but
   the page function had already awaited every panel's data before the browser
   chose. So opening Preferences, or Connections, or the profile form paid for a
   walk of the whole ruleset over the whole transaction history: 150 rules
   against 10,000 rows, in JavaScript, because a pattern is a JavaScript regular
   expression and `src/domain/rules.ts` records why the match cannot move into
   SQL. Measured on a real database, `/settings` cost within a few
   milliseconds of `/portfolio`, which analyses a decade of returns — and the
   production host is 5.7× slower per thread (khipu-private#187), so it was seconds there.

   THE HASH NEVER LEAVES THE BROWSER, WHICH IS WHY THIS IS AN ENDPOINT. The
   server cannot know which panel is open, so "compute it only for the panel
   that needs it" has to be asked for from the client — and AGENTS.md
   § Performance is unambiguous about the shape that takes: "A CLIENT-SIDE POLL
   MUST BE A ROUTE HANDLER, NEVER A SERVER ACTION", because an action's reply
   carries the re-rendered RSC payload of the calling page. This is not a poll,
   but the reasoning is identical and stronger: an action asked for this figure
   would re-render the settings page in order to report a number the settings
   page no longer computes.

   A READ, AND THE ONLY ROUTE HANDLER HERE THAT WRITES NOTHING BY DESIGN.
   `/internal/prices/refresh` and `/internal/sources/refresh` are handlers because they
   START A SYNC; this one is a handler because it is expensive and conditional.
   AGENTS.md's rule that "server actions are the only mutation path" is
   untouched — nothing here mutates.
--------------------------------------------------------------------------- */

/** Never cached: the figure exists to describe the state of the data right now. */
export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = sessionContext(await currentScope());
  return Response.json(await getRuleDrift(ctx, undefined), {
    headers: { "cache-control": "no-store" },
  });
}
