import type { OwnTransfers } from "@/lib/own-transfers";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The overview's charts, as data — pure, and over the months a window chose.

   `ids` is a set of CLOSED months, never "the last twelve" counted here: the
   score's year from `lib/baseline.ts` by default, or the window the reader
   picked (`lib/overview-period.ts`). The running month, or one a broken bank
   left short, would drag a bar down for a reason that is not the reader's
   spending.

   ONE MONTH, ONE SHAPE (`OverviewMonth`). The server turns each closed month
   into its income, its three buckets and its day-to-day categories once, and
   the browser sums whichever months a window covers — so a change of timeframe
   is a re-render rather than a request, and the tiles, the flow chart and the
   day-to-day ranking are all read from the same few numbers.
--------------------------------------------------------------------------- */

export type FlowMonth = { month: string; income: number; fixed: number; variable: number; invest: number };

/** One closed month, as the overview reads it. */
export type OverviewMonth = FlowMonth & {
  /** Day-to-day spending that month, by category. */
  dayToDay: Array<{ label: string; amount: number }>;
  /** What the month's share trades sold over what they bought, when it was a net sale. */
  netSales?: number;
  /** What moved to or from accounts Khipu does not hold that month, gross. */
  ownTransfers?: OwnTransfers;
};

/** A month of the read model, reduced to what the overview draws. */
export function monthOf(p: Period): OverviewMonth {
  const t = { fixed: 0, variable: 0, invest: 0 };
  const day = new Map<string, number>();
  for (const l of p.lines) {
    t[l.bucket] += l.amount;
    if (l.bucket === "variable") day.set(l.category, (day.get(l.category) ?? 0) + l.amount);
  }
  return {
    month: p.id, income: p.netIncome, ...t,
    dayToDay: [...day].map(([label, amount]) => ({ label, amount })),
    ...(p.netSales ? { netSales: p.netSales } : {}),
    ...(p.ownTransfers ? { ownTransfers: p.ownTransfers } : {}),
  };
}

/** Each of these months' income and its three buckets, oldest first. */
export function yearFlow(months: OverviewMonth[], ids: string[]): FlowMonth[] {
  const wanted = new Set(ids);
  return months
    .filter((m) => wanted.has(m.month))
    .sort((a, b) => a.month.localeCompare(b.month))
    .map(({ month, income, fixed, variable, invest }) => ({ month, income, fixed, variable, invest }));
}

/**
 * Day-to-day spending by category over these months, largest first.
 *
 * DAY-TO-DAY ONLY, because it is the bucket a reader can move this month: rent
 * is a contract, investing is the goal, and a ranked list led by them would
 * point at the two things nobody should cut first.
 */
export function topDayToDay(months: OverviewMonth[], ids: string[], n: number) {
  const wanted = new Set(ids);
  const by = new Map<string, number>();
  for (const m of months) {
    if (!wanted.has(m.month)) continue;
    for (const d of m.dayToDay) by.set(d.label, (by.get(d.label) ?? 0) + d.amount);
  }
  return [...by].map(([label, amount]) => ({ label, amount }))
    .filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, n);
}

/** How many months Cashflow draws beside the one it is reading. */
const AROUND = 12;

/**
 * Twelve months with `month` among them, oldest first.
 *
 * THE LAST TWELVE CLOSED ONES WHEN IT IS ONE OF THEM, so stepping from October to November
 * moves the mark and not the chart. An older month, or one still running, ends the run
 * itself. A month worked out from others (`derived`) is not a record of one, so it is
 * never a column.
 */
export function monthsAround(periods: Period[], month: string, closedThrough: string | undefined): FlowMonth[] {
  const dated = periods.filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id)).sort((a, b) => a.id.localeCompare(b.id));
  const upTo = (id: string) => dated.filter((p) => p.id <= id).slice(-AROUND);
  const closed = closedThrough ? upTo(closedThrough) : [];
  const run = closed.some((p) => p.id === month) ? closed : upTo(month);
  return yearFlow(run.map(monthOf), run.map((p) => p.id));
}
