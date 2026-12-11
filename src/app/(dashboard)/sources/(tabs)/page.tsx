import { Sources } from "@/views/Sources";
import { currentScope } from "@/lib/auth/current";
import { getAccountsOverview } from "@/services/accounts";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Sources: the accounts, read on the server and handed over as rows (#103).

   THE READ IS THE SERVICE'S (`getAccountsOverview`, ADR-0009), the one an API
   caller gets too, so the screen and an agent asked "what accounts do I have"
   cannot answer differently. This page resolves the session and renders; it
   imports nothing from `@/lib` but the session, which
   `services/__tests__/import-graph.test.ts` holds it to.

   PLAIN DATA ONLY. The table is a client component — it renames, deletes and
   creates through `app/accounts/actions.ts` — so nothing that crosses this
   boundary may be a function. FRESHNESS ARRIVES COMPUTED (`freshness`), by the
   same `sourceFreshness` the rail's count reads, so the page imports no staleness
   rule of its own and cannot disagree with the rail. No balance is drawn here, so
   no conversion table and no reporting currency cross the boundary.

   `app/accounts/actions.ts` HAS ALWAYS BEEN HERE and is not a collision: a
   folder with no `page.tsx` is not a route. `app/transactions/actions.ts` sits
   beside `(dashboard)/transactions/page.tsx` in exactly this arrangement.
--------------------------------------------------------------------------- */

export default async function SourcesPage() {
  const ctx = sessionContext(await currentScope());
  const { accounts, currencies, freshness } = await getAccountsOverview(ctx, undefined);

  return <Sources accounts={accounts} currencies={currencies} freshness={freshness} />;
}
