import type { CategoryMonth } from "@/domain/reporting";

/* ---------------------------------------------------------------------------
   A category that spent unusually much last month, measured against itself.

   THE IDEA IS BORROWED AND THE ARITHMETIC IS NOT. Every budgeting app ships
   some form of "Groceries was 71% over your 11-month average", and the version
   that is usually shipped is wrong in a way nobody notices: the average
   INCLUDES the spike. A month that doubles its category drags the mean up with
   it, so the stated deviation is smaller than the real one and the figure is
   circular — the baseline is partly the thing being measured against it.

   THE BASELINE HERE EXCLUDES THE CANDIDATE MONTH, and is a trimmed mean of what
   is left, so one earlier outlier cannot set the bar either. `categories.ts` §
   trimmedMean makes the same argument for budgets; this is the same idea with
   the month under test held out.

   IT IS DELIBERATELY NOT A `latest` OFF `categoryStats`. That field is
   documented as "most recent full month" and is not one: nothing in
   `category-spend.sql` filters the current month, so on the 3rd of March it is
   three days of March. Comparing three days against a trimmed mean of whole
   months is not a comparison. Completeness is decided here, from the month
   label, because that is the only place the caller's "today" is known.

   AND IT HAS NO ANNUAL VALUE, WHICH IS WHY IT RANKS BY SEVERITY. One month of
   overspending is not a yearly saving. Multiplying it by twelve would produce
   the largest number on the page for the least durable finding, and
   `signals.ts` refuses that kind of invented comparability by name.
--------------------------------------------------------------------------- */

export type Spike = {
  categoryId: string;
  name: string;
  /** `YYYY-MM` — the complete month this is about. */
  month: string;
  spent: number;
  /** Trimmed mean of the OTHER complete months. */
  typical: number;
  /** `spent - typical`, always positive. */
  overBy: number;
  /** How far over, as a percentage of `typical`. */
  pct: number;
  /** Complete months of history behind the baseline, excluding the candidate. */
  months: number;
};

export type SpikeOptions = {
  /** `YYYY-MM` for today. This month is incomplete and is never a candidate. */
  thisMonth: string;
  /** Months of baseline required before a deviation means anything. */
  minMonths?: number;
  /** Below this, being over is not worth a row whatever the percentage. */
  minExcess?: number;
  /** Below this, being over by a lot of money is just a big category. */
  minPct?: number;
};

const DEFAULTS = { minMonths: 4, minExcess: 50, minPct: 40 };

/** Drop the cheapest and dearest, then average. Same rule as the budget baseline. */
function trimmedMean(series: number[]): number {
  if (!series.length) return 0;
  const sorted = [...series].sort((a, b) => a - b);
  const trimmed = sorted.length >= 4 ? sorted.slice(1, -1) : sorted;
  return trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
}

/**
 * Categories whose most recent COMPLETE month stands out against their own past.
 *
 * Ranked by how much money the excess is, because between two equally unusual
 * months the larger one is the one worth reading first.
 */
export function categorySpikes(rows: CategoryMonth[], opts: SpikeOptions): Spike[] {
  const { minMonths, minExcess, minPct } = { ...DEFAULTS, ...opts };

  const byCategory = new Map<string, { name: string; months: Map<string, number> }>();
  for (const r of rows) {
    /* THE CURRENT MONTH IS DROPPED BEFORE ANYTHING ELSE. It is partial by
       definition, and a partial month is neither a candidate nor a fair
       contributor to the baseline it would be measured against. */
    if (r.month >= opts.thisMonth) continue;
    const c = byCategory.get(r.categoryId) ?? { name: r.name, months: new Map() };
    c.months.set(r.month, (c.months.get(r.month) ?? 0) + r.spent);
    byCategory.set(r.categoryId, c);
  }

  const out: Spike[] = [];

  for (const [categoryId, c] of byCategory) {
    const months = [...c.months].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const last = months.at(-1);
    if (!last) continue;

    const [month, spent] = last;
    const history = months.slice(0, -1).map(([, v]) => v);
    if (history.length < minMonths) continue;

    const typical = trimmedMean(history);
    if (typical <= 0) continue;

    const overBy = spent - typical;
    const pct = (overBy / typical) * 100;
    if (overBy < minExcess || pct < minPct) continue;

    /* IT HAS BEEN THIS HIGH BEFORE, SO IT IS NOT NEWS. A category that swings
       between 80 and 500 every few months is lumpy, not spiking, and firing on
       it every time it swings up is how a findings list becomes twelve amber
       badges nobody reads. Stated as "never higher than this" rather than as a
       volatility threshold because a reader can check it: the claim is that
       this is the most this category has ever cost in a month. */
    if (history.some((v) => v >= spent)) continue;

    out.push({
      categoryId, name: c.name, month, spent,
      typical: Math.round(typical * 100) / 100,
      overBy: Math.round(overBy * 100) / 100,
      pct: Math.round(pct),
      months: history.length,
    });
  }

  return out.sort((a, b) => b.overBy - a.overBy);
}
