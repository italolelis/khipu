/* ---------------------------------------------------------------------------
   When a Budget is a cap, and when it is a cap inside another cap.

   ONE PREDICATE, BECAUSE TWO COPIES OF IT DECIDE THE SAME FIGURE FROM OPPOSITE
   SIDES. The server partitions `totalBudgeted` with it — and that partition is
   the fix for a real double-count, where a €600 cap on a parent and a €100
   sub-limit inside it reported €700 committed, under-reporting what was left by
   exactly the sub-limit. The client indents rows and labels them "sub-limit"
   with it. They were written separately, in two worktrees, and they agree
   today; the moment they stop, the headline and the rows beneath it disagree
   again and nothing on screen could show a reader which was wrong.

   PURE, so the client view can import it. That is the only reason it is not in
   `categories.ts` beside the summary that uses it.

   NOT IN `category-tree.ts` either, which owns what a tree may BE. Whether a
   budget is a sub-limit is a question about budgets that happens to read a
   parent id; putting it there would make the tree module the place any question
   goes as long as it mentions a parent.
--------------------------------------------------------------------------- */

/** What this needs of a Category: its place in the tree, and its cap. */
export type Limited = {
  id: string;
  parentId: string | null;
  budget: number | null;
};

/** A budget that actually caps something. Zero and null are both "no cap". */
export const isCapped = (c: Limited): boolean => c.budget != null && c.budget > 0;

/** A shorter history does not support a typical month in the table or headline. */
export const TYPICAL_MIN_MONTHS = 3;

/**
 * Is this Category's cap already contained by its parent's?
 *
 * A PARENT MISSING FROM THE LIST CAPS NOTHING, the same reading the tree module
 * takes of a child whose parent was filtered out. Falling back to the row
 * itself would make every budgeted top-level Category report as capped from
 * above, and empty the total.
 */
export const isSubLimit = (rows: Limited[], c: Limited): boolean =>
  c.parentId != null && rows.some((r) => r.id === c.parentId && isCapped(r));

/**
 * What a set of Budgets commits in total: every cap, minus the sub-limits that
 * are spent inside a parent's cap. The server's `totalBudgeted` is this over the
 * saved budgets; the Budget screen calls it over saved budgets PLUS the figures
 * the reader is considering, so the bar moves as they adjust, by the same
 * partition and not a second definition of it.
 */
export const plannedTotal = (rows: Limited[]): number =>
  Math.round(
    rows.filter((c) => isCapped(c) && !isSubLimit(rows, c)).reduce((n, c) => n + (c.budget ?? 0), 0) * 100,
  ) / 100;

/* ---------------------------------------------------------------------------
   WHAT IS UNPLANNED EACH MONTH (ADR-0039).

   Expected income, less every Budget, less what the Categories with no Budget
   typically cost. The Budget hero leads with it, and the warning beneath the hero
   reads the same value, because "left to allocate" stopped after the second
   term and the warning took the third back: a €1,500 headline over a callout
   saying the plan was short. Two figures for one question.

   ONE FUNCTION, SO THE SERVER'S `projectedSurplus`, THE HERO AND THE CALLOUT
   CANNOT BE WORKED OUT THREE WAYS. The unbudgeted term is the existing
   twelve-month typical spend (`BudgetSummary.unbudgetedTypical`, from
   `categoryStats`); nothing here derives it again, and with every Category
   budgeted it is 0 and the result is the old income − budgeted.

   ROUNDED TO THE CENT, BECAUSE A COMPARISON DECIDES A TONE. Float residue
   (3000 − 1000.1 − 999.9 is 999.9999999999998) would let a hero print "€1,000"
   beside a check that sees something slightly under it. `+ 0` turns a −0 into 0,
   which `Money` would otherwise print as a signed zero.

   NOT CLAMPED. A plan that outspends its income is a negative figure and the
   reader is owed the size of it.
--------------------------------------------------------------------------- */
export const unplannedMonthly = (p: {
  expectedIncome: number;
  totalBudgeted: number;
  /** Typical monthly spend of Categories with no Budget, each counted once. */
  unbudgetedTypical: number;
}): number =>
  Math.round((p.expectedIncome - p.totalBudgeted - p.unbudgetedTypical) * 100) / 100 + 0;

/* ---------------------------------------------------------------------------
   THE OTHER SIDE OF THE PARTITION: what nothing caps.

   A Category with no Budget of its own and no budgeted parent above it is
   spending the plan does not hold to anything, and the hero's third term is its
   typical month. The server's `unbudgeted` list and `unbudgetedTypical` read
   this; so does the Budget screen's "if saved" preview while 12-month averages
   are staged (khipu-private#422), which is the reason it is here. A preview that
   worked the term out its own way would be a second definition of the hero, and
   the comment on `unplannedMonthly` is the history of what that costs.

   `ownTypical`, NOT `typical`: a parent's typical month rolls its children up,
   so counting both would add the children's euros twice.
--------------------------------------------------------------------------- */

/** Spending nothing caps: no Budget here, and none on the parent above. */
export const isUnbudgeted = (rows: Limited[], c: Limited): boolean => !isCapped(c) && !isSubLimit(rows, c);

/** The hero's third term over `rows`: the typical month of every uncapped Category that spends,
 *  over at least `TYPICAL_MIN_MONTHS`, the same rows the server lists as unbudgeted. */
export const unbudgetedTypical = (
  rows: Limited[],
  stats: Array<{ categoryId: string; ownTypical: number; months: number }>,
): number => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const sum = stats.reduce((n, s) => {
    const row = byId.get(s.categoryId);
    return row != null && isUnbudgeted(rows, row) && s.months >= TYPICAL_MIN_MONTHS && s.ownTypical > 0
      ? n + s.ownTypical : n;
  }, 0);
  return Math.round(sum * 100) / 100;
};
