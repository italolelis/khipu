import { reapplyRules } from "@/lib/rules";
import { netTransfers } from "@/lib/transfers";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   RE-FILE, THEN RE-NET: what a rule or category change owes the history.

   Since ADR-0029 a Rule outranks an own-name guess, so which legs netting
   flags depends on what the Rules file. Re-running the Rules alone left a
   freelancer's new income Rule categorising their business's payment as
   income while the row stayed flagged own_name and out of income, until some
   unrelated import re-ran netting. ADR-0008: the event that changes an input
   refreshes what is derived from it, in the same unit of work.

   NETTING RUNS ON BOTH SIDES OF THE SWEEP. A paired row is never asked about
   marking rules, so a pair the Rules no longer support has to come apart before
   the sweep, and the flags the sweep sets have to be paired after it.

   AND PRODUCTION CODE SWEEPS ONLY THROUGH HERE. A sweep with no netting after
   it leaves an outflow excluded while its inflow still counts as income.

   Its own module because `transfers.ts` already imports from `rules.ts`;
   calling netting from there would close the cycle.
--------------------------------------------------------------------------- */

/** Re-apply every Rule and rebuild netting. Returns the rows whose Category or internal flag changed. */
export async function refile(scope: Scope): Promise<number> {
  const before = await scope.store.transactions.list();
  await netTransfers(scope);
  await reapplyRules(scope);
  await netTransfers(scope);
  const after = new Map((await scope.store.transactions.list()).map((t) => [t.id, t]));
  return before.filter((t) => {
    const now = after.get(t.id)!;
    return now.categoryId !== t.categoryId || now.isInternal !== t.isInternal;
  }).length;
}
