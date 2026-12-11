import { Import } from "@/views/Import";
import { currentScope } from "@/lib/auth/current";
import { getImportPage } from "@/services/imports";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Sources → Import, the second tab (#116, ADR-0038). It was `/import`, a route of its
   own; that address redirects here through `MOVED_ROUTES`, query kept.

   THE ROUTE, AND `src/app/import/actions.ts` IS NOT ONE. That folder holds
   `stageStatement` and `commitStatement` and has no `page.tsx`, so it
   contributes no path — the same arrangement `app/transactions/actions.ts`
   already has alongside this group's `/transactions`.

   THE PAGE CALLS ONE OPERATION (khipu-private#249), `getImportPage`, which returns plain
   data: `ADAPTERS` carries functions — `detect`, `parse` — and a function cannot
   cross into a client component, so the Service picks out the four fields the
   upload actually renders. `setupHint` is one of them, and it being dropped from
   a list like this one is how five banks' export instructions came to be
   written, reviewed and never rendered.
--------------------------------------------------------------------------- */

export default async function ImportPage() {
  const scope = await currentScope();
  const data = await getImportPage(sessionContext(scope), undefined);

  return <Import reading={data.reading} sources={data.sources} />;
}
