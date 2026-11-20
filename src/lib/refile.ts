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

   Its own module because `transfers.ts` already imports from `rules.ts`;
   calling netting from there would close the cycle.
--------------------------------------------------------------------------- */

/** Re-apply every Rule, then rebuild netting and own-name flags. Returns the rows re-filed. */
export async function refile(scope: Scope): Promise<number> {
  const recategorised = await reapplyRules(scope);
  await netTransfers(scope);
  return recategorised;
}
