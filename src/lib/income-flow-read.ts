import { recentPeriodsWithStreams } from "@/db/rollup";
import { baselineFor } from "@/lib/baseline-read";
import { memo } from "@/lib/cache";
import { incomeFlows, type IncomeFlows } from "@/lib/income-flow";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM AND THE CHAIN, read on the server (khipu-private#420).

   THE SAME TWO READS THE MONEY FLOW MAKES, memoised per request: the baseline
   (which months are closed) and the rollup. Nothing here touches the database
   a second time, so the Overview's cost does not move. All three windows are
   built at once because they are a few dozen numbers each, and a switch that
   is a state change in the browser needs no request.
--------------------------------------------------------------------------- */

/** Matches the money flow's reach: three years, which holds every window with room. */
const REACH = 36;

export function incomeFlowRead(scope: Scope): Promise<IncomeFlows> {
  return memo(`income-flow:${scope.userId}`, async () => {
    const [{ baseline: b }, periods] = await Promise.all([baselineFor(scope), recentPeriodsWithStreams(scope, REACH)]);
    const closed = b.closedThrough
      ? periods.filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id) && p.id <= b.closedThrough!)
        .map((p) => p.id).sort().reverse()
      : [];
    return incomeFlows(periods, closed, new Date().toISOString().slice(0, 10));
  });
}
