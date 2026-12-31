import type { Performance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   The portfolio's value beside the money paid into it, small enough to send with a page.

   PURE, and derived from the same `Performance` that Returns draws, so the picture under
   the portfolio's figure and the chart on Returns are one series and cannot disagree.
--------------------------------------------------------------------------- */

export type ValueCurve = {
  /** The portfolio's total, as the page's figure states it, to check the line's end against. */
  total: number;
  points: Array<{ date: string; value: number; invested: number }>;
  /** Why "paid in" is not drawn: a trade in a currency with no rate. The value line stands. */
  withheld?: string;
  /**
   * Accounts whose positions no trade rebuilds, by name. THE LINE THEN ENDS BELOW THE
   * PORTFOLIO'S TOTAL, and a chart whose end disagrees with the figure above it has to
   * say so in the same breath, or one of the two reads as a mistake.
   */
  leavesOut: string[];
};

/** Points a line of any width needs. A decade of days is 2,500, and a chart is 900px wide. */
const ENOUGH = 180;

/** Every nth, and always the last: it is the one that is labelled. */
export function thin<T>(xs: readonly T[], target = 400): T[] {
  const step = Math.max(1, Math.ceil(xs.length / target));
  const out = xs.filter((_, i) => i % step === 0);
  if (xs.length && out.at(-1) !== xs.at(-1)) out.push(xs.at(-1)!);
  return out;
}

/** Null when there is no trade to rebuild a line from, or a single day of them. */
export function valueCurve(p: Performance | null, total: number): ValueCurve | null {
  if (!p || p.points.length < 2) return null;
  return {
    total,
    points: thin(p.points, ENOUGH).map(({ date, value, invested }) => ({ date, value, invested })),
    ...(p.tradesWithheld ? { withheld: p.tradesWithheld } : {}),
    leavesOut: (p.uncoveredAccounts ?? []).map((a) => a.name),
  };
}
