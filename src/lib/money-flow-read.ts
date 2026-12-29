import { recentPeriodsWithStreams } from "@/db/rollup";
import { baselineFor } from "@/lib/baseline-read";
import { memo } from "@/lib/cache";
import { MAX_RANGE_MONTHS } from "@/lib/month-range";
import { monthOf } from "@/lib/overview-charts";
import { windowOf, type MoneyFlowWindow, type PeriodChoice } from "@/lib/overview-period";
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

export type { MoneyFlowWindow };

/**
 * The window a choice names, resolved and summed. Memoised per request.
 *
 * IT REACHES BACK `MAX_RANGE_MONTHS`, which covers every preset with room for a custom range:
 * a slice of the request's rollup. ONE MONTH MORE IS TAKEN, only to know whether the slice cut
 * anything off, so a range from before it can say so.
 */
export function moneyFlowWindow(scope: Scope, choice: PeriodChoice): Promise<MoneyFlowWindow> {
  const key = "preset" in choice ? choice.preset : `${choice.from}:${choice.to}`;
  return memo(`money-flow:${scope.userId}:${key}`, async () => {
    const [{ baseline: b }, read] = await Promise.all([
      baselineFor(scope), recentPeriodsWithStreams(scope, MAX_RANGE_MONTHS + 1),
    ]);
    const periods = read.slice(0, MAX_RANGE_MONTHS);
    const reachFrom = read.length > periods.length ? periods.at(-1)!.id : undefined;
    const closedPeriods = b.closedThrough
      ? periods.filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id) && p.id <= b.closedThrough!)
        .sort((x, y) => y.id.localeCompare(x.id))
      : [];
    return windowOf(choice, closedPeriods.map(monthOf), new Date().toISOString().slice(0, 10), b.year?.ids ?? [], closedPeriods, reachFrom);
  });
}
