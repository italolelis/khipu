import { Budget } from "@/views/Budget";
import { currentScope } from "@/lib/auth/current";
import { getBudgets } from "@/services/budgets";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

export default async function BudgetPage() {
  const b = await getBudgets(sessionContext(await currentScope()), undefined);
  return (
    <Budget
      summary={b.summary}
      categories={b.categories}
      stats={b.stats}
      pressure={b.pressure}
      prefill={b.prefill}
      aiConnected={b.aiConnected}
    />
  );
}
