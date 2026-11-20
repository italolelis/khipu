import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

/* WHAT THIS TAB READS: The performance walk (331ms), which only this tab and By month draw. Memoised per request.
   Nothing else is computed to draw it (ADR-0030: each tab computes only what it
   shows). */
export default async function PortfolioReturnsPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const params = await searchParams;
  const scope = await currentScope();
  const p = await getPortfolioPage(sessionContext(scope), { reading: "returns", params });

  return <Portfolio reading="returns" {...p} />;
}
