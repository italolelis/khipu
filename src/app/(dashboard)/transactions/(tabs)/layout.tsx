import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getNeedsReview } from "@/services/review";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Transactions' tabs (ADR-0030), the template Equity set. The strip is the
   layout's and each tab's page owns its hero and its reads.

   THE REVIEW BADGE IS READ HERE AND IS THE SAME NUMBER THE HEROES SHOW, because
   it is `getNeedsReview`'s `reviewCount`: the `uncategorised` tab count PLUS the
   model Rules awaiting the reader (khipu-private#418). The Review hero and the All hero's
   "to review" link read the same field, so tab and heroes cannot disagree. `countOnly` skips
   the grouping, so drawing the strip on the ledger costs one scalar read.
--------------------------------------------------------------------------- */
export default async function TransactionsTabsLayout({ children }: { children: ReactNode }) {
  const ctx = sessionContext(await currentScope());
  const { reviewCount } = await getNeedsReview(ctx, { countOnly: true });
  return (
    <>
      <SectionTabs section="transactions" counts={{ review: reviewCount }} />
      {children}
    </>
  );
}
