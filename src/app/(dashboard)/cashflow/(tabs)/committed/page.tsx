import { CashflowCommitted } from "@/views/CashflowCommitted";
import { currentScope } from "@/lib/auth/current";
import { getCashflow } from "@/services/cashflow";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* THE COMMITTED TAB READS THE OUTLOOK AND NOTHING ELSE: no month's rollup, no Category tree. A total
   that left something out says so beside the total (`committedExcluded`), the same rule NetWorth
   follows for an account with no rate. */
export default async function CashflowCommittedPage() {
  const c = await getCashflow(sessionContext(await currentScope()), { reading: "committed" });
  return (
    <CashflowCommitted
      currency={c.data.meta.currency ?? "EUR"}
      months={c.committed}
      excluded={c.committedExcluded}
      sources={c.committedSources}
    />
  );
}
