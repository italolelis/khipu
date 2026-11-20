import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

/* WHAT THIS TAB READS: Dividends only: payment history and the forward calendar. No performance walk, no lots.
   Nothing else is computed to draw it (ADR-0030: each tab computes only what it
   shows). */
export default async function PortfolioIncomePage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const params = await searchParams;
  const scope = await currentScope();
  const p = await getPortfolioPage(sessionContext(scope), { reading: "income", params });

  return <Portfolio reading="income" {...p} />;
}
