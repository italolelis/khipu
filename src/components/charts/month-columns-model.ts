import { niceDomain } from "@/lib/chart-scale";
import { monthLabel } from "@/lib/format";
import type { FlowMonth } from "@/lib/overview-charts";

/* ---------------------------------------------------------------------------
   Closed months side by side, each one column of what came in, split by where it went.

   EACH COLUMN IS THE CORDS, STOOD UP: fixed at the bottom, then day-to-day, invested,
   and what was left over on top, so the height is the month's income and the reader sees
   the same four colours in the same order as the picture above it.

   A MONTH THAT SPENT MORE THAN IT EARNED has nothing left to put on top, and its column
   is as tall as what went OUT. `incomeAt` then says how high the income reached, and the
   chart draws a line there: the part of the column above it is what was not covered.
--------------------------------------------------------------------------- */

export type ColumnPart = "fixed" | "variable" | "invest" | "left";

export type MonthColumn = {
  month: string;
  income: number;
  /** Income less everything that went out; negative when more went out. */
  left: number;
  /** Bottom to top, as percentages of the plot's height. */
  parts: Array<{ key: ColumnPart; amount: number; height: number }>;
  /** Percent of the plot's height, on a month where more went out than came in. */
  incomeAt?: number;
};

export type MonthColumnsModel = { columns: MonthColumn[]; ticks: number[]; top: number };

export function monthColumns(months: FlowMonth[]): MonthColumnsModel {
  const rows = months.map((m) => {
    const amounts = { fixed: Math.max(m.fixed, 0), variable: Math.max(m.variable, 0), invest: Math.max(m.invest, 0) };
    const out = amounts.fixed + amounts.variable + amounts.invest;
    return { month: m.month, income: m.income, amounts, out, left: m.income - out };
  });
  const nice = niceDomain(0, Math.max(...rows.map((r) => Math.max(r.income, r.out)), 1));
  /* The top gridline can sit a whole step above the tallest month; that step is empty
     paper, so it goes. */
  const step = nice.hi / nice.count;
  const peak = Math.max(...rows.map((r) => Math.max(r.income, r.out)), 0);
  const count = Math.max(1, Math.ceil(peak / step - 1e-9));
  const top = step * count;
  const share = (n: number) => (n / top) * 100;

  return {
    top,
    ticks: Array.from({ length: count + 1 }, (_, i) => step * i),
    columns: rows.map((r) => ({
      month: r.month, income: r.income, left: r.left,
      parts: ([
        ["fixed", r.amounts.fixed], ["variable", r.amounts.variable],
        ["invest", r.amounts.invest], ["left", Math.max(r.left, 0)],
      ] as Array<[ColumnPart, number]>)
        .filter(([, n]) => n > 0.005)
        .map(([key, amount]) => ({ key, amount, height: share(amount) })),
      /* Within half a unit is a month that broke even, not one that ran short. */
      ...(r.left < -0.5 ? { incomeAt: share(Math.max(r.income, 0)) } : {}),
    })),
  };
}

/**
 * What the months say, in one line, as the chart's title.
 *
 * COUNTED, NOT JUDGED: how many months ran short, or which one left the most. A title
 * that said "a good year" would be an opinion with no row behind it.
 */
export function monthsHeadline(months: FlowMonth[]): string {
  const { columns } = monthColumns(months);
  const short = columns.filter((c) => c.incomeAt !== undefined);
  if (short.length === columns.length && columns.length > 1) return "More went out than came in, every month";
  if (short.length === 1) return `More went out than came in, in ${monthLabel(short[0]!.month)}`;
  if (short.length > 1) return `More went out than came in, in ${short.length} of ${columns.length} months`;
  if (!columns.length) return "Month by month";
  const most = Math.max(...columns.map((c) => c.left));
  const best = columns.filter((c) => most - c.left < 0.5);
  /* Months that tie have no winner, and naming the first of them would invent one. */
  return best.length === 1 ? `${monthLabel(best[0]!.month)} left the most over` : "No month spent more than it took in";
}
