import { recentPeriodsWithStreams } from "@/db/rollup";
import { baselineFor } from "@/lib/baseline-read";
import { memo } from "@/lib/cache";
import { monthOf } from "@/lib/overview-charts";
import { parseChoice, windowOf, type MoneyFlowWindow } from "@/lib/overview-period";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   ONE TIMEFRAME OF THE OVERVIEW'S MONEY FLOW, read on the server.

   QUERIED WHEN IT IS PICKED, NOT SHIPPED AHEAD. The first version sent every
   closed month to the browser and summed whichever a window covered; the owner
   asked for the window to be fetched once chosen, which is also this repo's own
   rule for a panel the browser chooses (AGENTS.md § A page that mounts one panel
   must not await five). So the page reads the window it opens on, and a pick asks
   `/internal/overview/flow` for exactly one more — never the overview, whose
   analyses are the slow part of that page.

   CHEAP BY CONSTRUCTION: the baseline (which months are closed, and the score's
   own year) and the request's one memoised rollup, sliced. The picker's calendar
   comes with every answer — the closed months a range may hold and what each
   preset covers today — because it is a list of month names, not data.

   THE INCOME CARD RIDES THE SAME ANSWER (#105). It had its own read and its own
   three windows; it now reads the page's one timeframe, so a pick that moves the
   tiles moves it too, in the same response. That makes this the rollup WITH income
   streams, one more aggregate over the credits, paid once per pick rather than the
   page paying it for a card that a pick could not change.
--------------------------------------------------------------------------- */

/**
 * How many months a window may reach back: three years, which covers every
 * preset with room for a custom range. A slice of the request's rollup.
 */
const REACH = 36;

export type { MoneyFlowWindow };

/** The window a query names (`?period=` or `?from=&to=`), resolved and summed. Memoised per request. */
export function moneyFlowWindow(
  scope: Scope, query: Record<string, string | string[] | undefined>,
): Promise<MoneyFlowWindow> {
  const choice = parseChoice(query);
  const key = "preset" in choice ? choice.preset : `${choice.from}:${choice.to}`;
  return memo(`money-flow:${scope.userId}:${key}`, async () => {
    const [{ baseline: b }, periods] = await Promise.all([baselineFor(scope), recentPeriodsWithStreams(scope, REACH)]);
    const closedPeriods = b.closedThrough
      ? periods.filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id) && p.id <= b.closedThrough!)
        .sort((x, y) => y.id.localeCompare(x.id))
      : [];
    return windowOf(choice, closedPeriods.map(monthOf), new Date().toISOString().slice(0, 10), b.year?.ids ?? [], closedPeriods);
  });
}
