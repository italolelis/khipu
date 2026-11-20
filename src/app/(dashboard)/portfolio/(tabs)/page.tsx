import { redirectLegacyTab } from "@/components/chrome/legacy-tab-redirect";
import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

/* WHAT THIS TAB READS: Holdings only: the allocation bar and its findings need no price history, no lots, no dividends.
   Nothing else is computed to draw it (ADR-0030: each tab computes only what it
   shows). */
export default async function PortfolioAllocationPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const params = await searchParams;

  /* AN OLD `?view=` LINK BELONGS ON ITS ROUTE (ADR-0030). Permanent, and before
     any read, because it needs none. */
  redirectLegacyTab("portfolio", params);
  const scope = await currentScope();
  const p = await getPortfolioPage(sessionContext(scope), { reading: "allocation", params });

  return <Portfolio reading="allocation" {...p} />;
}
