import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

/* WHAT THIS TAB READS: The performance walk, for the matrix. Not the lots, not the dividends.
   Nothing else is computed to draw it (ADR-0030: each tab computes only what it
   shows). */
export default async function PortfolioMonthsPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const params = await searchParams;
  const scope = await currentScope();
  const p = await getPortfolioPage(sessionContext(scope), { reading: "months", params });

  return <Portfolio reading="months" {...p} />;
}
