import type { ExpectedCharge } from "./types";

/* ---------------------------------------------------------------------------
   Turning expected charges into the two questions anyone actually asks.

   PURE, AND SEPARATE FROM THE SOURCES ON PURPOSE. The adapters touch the
   database; everything here is arithmetic over a list, so it can be tested with
   a literal array and no fixture. The bugs this file could contain are all
   arithmetic bugs, and arithmetic bugs are exactly the kind this project has
   shipped before when the maths lived inside something that needed a database
   to run.
--------------------------------------------------------------------------- */

/** What a set of expected charges costs per month, by category. */
export type CommittedByCategory = Map<string | null, {
  /** Averaged across the window, so a yearly charge does not spike one month. */
  monthly: number;
  /** What produced it, for provenance on screen. */
  items: Array<{ label: string; monthly: number; sourceId: string; ref: string }>;
}>;

/**
 * Monthly run-rate per category, over a window.
 *
 * AVERAGED RATHER THAN ACTUAL, and the distinction matters. A €300 yearly policy
 * lands entirely in one month; asked "what do I commit each month", the useful
 * answer is €25, not €300 in March and nothing after. That is the figure to
 * compare against a monthly budget.
 *
 * `expectedByMonth` below answers the other question — what actually leaves the
 * account in a given month — and the two must not be confused. A budget is a
 * run-rate; a bank balance is a calendar.
 */
export function committedByCategory(
  charges: ExpectedCharge[], months: number,
): CommittedByCategory {
  const out: CommittedByCategory = new Map();
  if (months <= 0) return out;

  for (const c of charges) {
    const entry = out.get(c.categoryId) ?? { monthly: 0, items: [] };
    const monthly = c.amount / months;
    entry.monthly += monthly;

    // One line per thing, not per charge: twelve monthly charges from one
    // subscription is one commitment, and listing it twelve times would make
    // the provenance useless.
    const existing = entry.items.find((i) => i.sourceId === c.sourceId && i.ref === c.ref);
    if (existing) existing.monthly += monthly;
    else entry.items.push({ label: c.label, monthly, sourceId: c.sourceId, ref: c.ref });

    out.set(c.categoryId, entry);
  }

  for (const entry of out.values()) entry.items.sort((a, b) => b.monthly - a.monthly);
  return out;
}

export type ExpectedMonth = {
  /** YYYY-MM */
  month: string;
  total: number;
  byCategory: Map<string | null, number>;
  charges: ExpectedCharge[];
};

/**
 * What actually leaves the account, month by month.
 *
 * Every month in the window appears, including empty ones — a gap in a series
 * of months reads as missing data rather than as a month with nothing in it.
 */
export function expectedByMonth(charges: ExpectedCharge[], monthKeys: string[]): ExpectedMonth[] {
  const buckets = new Map<string, ExpectedMonth>(
    monthKeys.map((month) => [month, { month, total: 0, byCategory: new Map(), charges: [] }]),
  );

  for (const c of charges) {
    const bucket = buckets.get(c.date.slice(0, 7));
    if (!bucket) continue;
    bucket.total += c.amount;
    bucket.byCategory.set(c.categoryId, (bucket.byCategory.get(c.categoryId) ?? 0) + c.amount);
    bucket.charges.push(c);
  }

  for (const b of buckets.values()) b.charges.sort((a, z) => a.date.localeCompare(z.date));
  return monthKeys.map((m) => buckets.get(m)!);
}

/**
 * What a typical month in the window actually costs.
 *
 * A MEDIAN, AND IT USED TO BE A MEAN. That was defensible while the only things
 * in this series were subscriptions and the occasional invoice — twelve similar
 * months, where the mean and the median agree. Then property instalments and
 * loan repayments arrived, and an off-plan purchase puts a €120,000 handover in
 * one month and nothing like it in the other eleven. The mean of that is
 * €13,600, rendered at figure size under the words "a month, already committed",
 * and it is true of no month in the series: ten of them cost about €2,700 and
 * one costs €122,700.
 *
 * The median says €2,700, which is what a typical month costs and what the word
 * "typical" promises. Nothing is hidden by it — the same tile states the total
 * across the window and names the heaviest month by name and figure, so the
 * balloon is louder than it was, not quieter.
 *
 * THE CURRENT MONTH IS SKIPPED because it is part-spent: whatever was due on the
 * 3rd has already left and is a transaction now, so including it drags the
 * figure down for a reason that has nothing to do with what a month costs.
 *
 * Here rather than in the component because this is arithmetic over a list, and
 * a statistic computed inline in JSX is a statistic nobody tested — which is
 * exactly how the mean survived into a series it no longer suited.
 */
export function typicalMonth(months: ExpectedMonth[]): number {
  const rest = months.slice(1);
  if (!rest.length) return 0;
  const sorted = rest.map((m) => m.total).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  /* An even count averages the middle pair, which is the ordinary definition and
     matters here: eleven months is odd today only because the window happens to
     be twelve. */
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/* ------------------------------ budget pressure -------------------------- */

export type BudgetPressure = {
  categoryId: string;
  name: string;
  budget: number;
  /** Committed run-rate that lands in this category. */
  committed: number;
  /** committed − budget. Positive means the budget cannot be met. */
  over: number;
  /** How much of the budget is gone before any discretionary spending. */
  share: number;
  items: Array<{ label: string; monthly: number; sourceId: string; ref: string }>;
};

/**
 * Budgets whose own committed spending already exceeds them.
 *
 * THIS IS A DIFFERENT STATEMENT FROM "YOU OVERSPENT", and a much stronger one. A
 * budget exceeded last month is history and might not repeat. A budget smaller
 * than the contracts already signed against it cannot be met in any month, by
 * anyone, without cancelling something — and nothing in a spending report says
 * so, because a spending report only ever looks backwards.
 *
 * `warnAt` catches the near-miss too: a category 90% consumed by commitments
 * leaves nothing for the discretionary spending the budget was presumably for.
 */
export function budgetPressure(
  budgets: Array<{ categoryId: string; name: string; budget: number }>,
  committed: CommittedByCategory,
  warnAt = 0.9,
): BudgetPressure[] {
  return budgets
    .map((b) => {
      const entry = committed.get(b.categoryId);
      const value = entry?.monthly ?? 0;
      return {
        categoryId: b.categoryId,
        name: b.name,
        budget: b.budget,
        committed: value,
        over: value - b.budget,
        share: b.budget > 0 ? value / b.budget : 0,
        items: entry?.items ?? [],
      };
    })
    .filter((p) => p.share >= warnAt && p.committed > 0)
    .sort((a, b) => b.over - a.over);
}
