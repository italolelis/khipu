import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

/* WHAT THIS TAB READS: The lot ledgers and the jurisdiction's holding-period rule. No performance walk.
   Nothing else is computed to draw it (ADR-0030: each tab computes only what it
   shows). */
export default async function PortfolioCryptoPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const params = await searchParams;
  const scope = await currentScope();
  const p = await getPortfolioPage(sessionContext(scope), { reading: "crypto", params });

  return <Portfolio reading="crypto" {...p} />;
}
