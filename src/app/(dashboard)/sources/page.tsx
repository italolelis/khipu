import { Accounts } from "@/views/Accounts";
import { currentScope } from "@/lib/auth/current";
import { getAccountsOverview } from "@/services/accounts";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   The accounts, read on the server and handed over as rows.

   THE READ IS THE SERVICE'S (`getAccountsOverview`, ADR-0009), the one an API
   caller gets too, so the screen and an agent asked "what accounts do I have"
   cannot answer differently. This page resolves the session and renders; it
   imports nothing from `@/lib` but the session, which
   `services/__tests__/import-graph.test.ts` holds it to.

   PLAIN DATA ONLY. The table is a client component — it renames, deletes and
   creates through `app/accounts/actions.ts` — so nothing that crosses this
   boundary may be a function. Conversion needs the FX table, which has no
   business being serialised into a browser, so the rows arrive already
   converted and the reporting currency is passed along with them: a row has to
   be able to say when its own balance is not in it.

   `app/accounts/actions.ts` HAS ALWAYS BEEN HERE and is not a collision: a
   folder with no `page.tsx` is not a route. `app/transactions/actions.ts` sits
   beside `(dashboard)/transactions/page.tsx` in exactly this arrangement.
--------------------------------------------------------------------------- */

export default async function AccountsPage() {
  const ctx = sessionContext(await currentScope());
  const { accounts, currencies, baseCurrency } = await getAccountsOverview(ctx, undefined);

  return <Accounts accounts={accounts} currencies={currencies} baseCurrency={baseCurrency} />;
}
