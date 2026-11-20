import { currentScope } from "@/lib/auth/current";
import { previewSnapshot } from "@/services/ai";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   Exactly what would be transmitted to a model, built when somebody asks to
   see it.

   IT IS THE WHOLE READ MODEL BEHIND A CLOSED DISCLOSURE. `snapshot()` calls
   `getFinanceData`, computes net worth, the month's cashflow, the runway and
   the idle-cash figure — and the settings page awaited all of it on every load
   so that a `<pre>` nobody had opened would have something in it. khipu-private#188 put the
   unexplained remainder of that page at about 70 ms locally, and this is most
   of it; on the production host, which is 5.7× slower per thread (khipu-private#187), the
   read model is the most expensive thing the app does.

   A ROUTE HANDLER RATHER THAN THE ACTION IT WRAPS, for the reason AGENTS.md
   § Performance gives: an action's reply always carries the re-rendered RSC
   payload of the calling page, so asking an action for this text would
   re-render the settings page to fetch a string. `previewSnapshot` stays as it
   was — it is the one function that decides what leaves this machine, and
   having two ways to build that text is exactly the drift the promise above the
   disclosure must not acquire.

   THE PROMISE IS NOT DEFERRED WITH IT. The sentence naming what is sent — no
   merchant names, no individual transactions, no IBANs — is rendered with the
   card, because a claim that arrives after the reader has decided to trust it
   is not a claim.
--------------------------------------------------------------------------- */

/** Never cached: it describes the data as it stands, not as it was. */
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await previewSnapshot(sessionContext(await currentScope()), undefined), {
    headers: { "cache-control": "no-store" },
  });
}
