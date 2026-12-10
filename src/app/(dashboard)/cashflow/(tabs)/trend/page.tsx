import { CashflowTrend } from "@/views/CashflowTrend";
import { currentScope } from "@/lib/auth/current";
import { getCashflow } from "@/services/cashflow";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* THE TREND TAB READS THE CLOSED MONTHS' WINDOW AND NOTHING ELSE (ADR-0030): no month's lines, no
   Category tree, no outlook. `reading: "trend"` is what tells the Service. */
export default async function CashflowTrendPage() {
  const c = await getCashflow(sessionContext(await currentScope()), { reading: "trend" });
  if (!c.trend) return null;
  return <CashflowTrend currency={c.data.meta.currency ?? "EUR"} trend={c.trend} />;
}
