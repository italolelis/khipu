import { isCostUnknown, isPriced, positionsByAccount, type AccountPositions } from "./portfolio";
import { descendantIds, leavesFor, pathLabel, type Nestable } from "./category-tree";
import { ownTransfersWithheld, type OwnTransfers } from "./own-transfers";
import { DEFAULT_PREFERENCES, type Preferences } from "./preferences";
import {
  LIQUID_KINDS, SPEND_BUCKETS,
  type Account, type AccountKind, type Budget, type FinanceData, type Period,
} from "./schema";

/* ---------------------------------------------------------------------------
   Derived metrics.

   This is where personal-finance doctrine lives, kept out of the components so
   the definitions are testable and stated once.

   Thresholds are DEFAULTS, not laws. Six months of runway is right for
   variable pay and overkill for two stable salaries; a 1% idle-cash line is
   meaningless in a country with 12% base rates. Each function therefore takes
   the user's preferences and falls back to the default, so the doctrine stays
   in one place while remaining the user's to disagree with.
--------------------------------------------------------------------------- */

/** @deprecated Read `preferences.emergencyMonths`. Kept as the default. */
export const EMERGENCY_MONTHS_TARGET = DEFAULT_PREFERENCES.emergencyMonths;

/** @deprecated Read `preferences.idleCashRate`. Kept as the default. */
export const IDLE_CASH_RATE_THRESHOLD = DEFAULT_PREFERENCES.idleCashRate;

/**
 * Qualitative label for a savings rate, relative to the user's OWN target.
 *
 * Bands were previously fixed at 25/15/10%, which quietly told someone
 * deliberately saving 8% while clearing debt that they were failing. Judging
 * against a stated target is both kinder and more useful.
 */
export type SavingsBand = { label: string; tone: "pos" | "warn" | "neg" };

export function savingsBand(rate: number, target = DEFAULT_PREFERENCES.targetSavingsRate): SavingsBand {
  if (rate >= target * 1.25) return { label: "Ahead of target", tone: "pos" };
  if (rate >= target) return { label: "On target", tone: "pos" };
  if (rate >= target * 0.6) return { label: "Near target", tone: "warn" };
  return { label: "Below target", tone: "neg" };
}

/** @deprecated Use `savingsBand`. Retained so older callers still compile. */
export const SAVINGS_BANDS = [
  { min: 25, label: "Strong", tone: "pos" },
  { min: 15, label: "Healthy", tone: "pos" },
  { min: 10, label: "Adequate", tone: "warn" },
  { min: -Infinity, label: "Below target", tone: "neg" },
] as const;

export type BucketTotals = {
  fixed: number;
  invest: number;
  variable: number;
  spend: number;
  surplus: number;
};

export function bucketTotals(period: Period): BucketTotals {
  const t = { fixed: 0, invest: 0, variable: 0 };
  for (const l of period.lines) t[l.bucket] += l.amount;
  const spend = t.fixed + t.invest + t.variable;
  return { ...t, spend, surplus: period.netIncome - spend };
}

/* ---------------------------------------------------------------------------
   LEFT OVER (GLOSSARY.md): money in, less what was spent and what was invested,
   over a window of Closed months. The money that was given no job.

   ONE FUNCTION FOR EVERY SURFACE. The Overview leads with it and the Cashflow
   Sankey reads it too (#117); two surfaces that each subtracted for themselves
   would one day print two figures under one name. It composes sums that already
   exist (`YearTotals` for a window, `bucketTotals` for a month) and defines no
   new one. The inputs are the window's TOTALS and the Closed months they span;
   the answer is a typical month's figure, which is what the page leads with, and
   the window's whole.

   IT IS NOT THE SAVINGS RATE. Investing counts toward saving and is already
   subtracted here, so a month can save a fifth of its income and leave nothing
   over. A NEGATIVE IS KEPT, never clamped to zero: investing larger than what
   remained after spending was paid from money already held, and a floor would
   hide it. And a window with no income has an amount and no share, because a
   share of nothing is not zero.
--------------------------------------------------------------------------- */

export type LeftOver =
  | {
    kind: "known";
    /** The Closed months the totals span. */
    months: number;
    /** A typical month's Left over: the window's whole over its months. */
    perMonth: number;
    /** The window's whole. */
    total: number;
    /** `perMonth` as a percentage of money in; absent when no money came in. */
    share?: number;
  }
  | { kind: "withheld"; reason: string };

/** `-0` reads as a sign to anything that inspects it, and means nothing. */
const noNegativeZero = (n: number) => (n === 0 ? 0 : n);

export function leftOver(
  w: { months: number; moneyIn: number; spent: number; invested: number },
): LeftOver {
  if (!(w.months > 0)) {
    return { kind: "withheld", reason: "no month has closed yet, so there is no month to measure" };
  }
  const total = w.moneyIn - w.spent - w.invested;
  return {
    kind: "known",
    months: w.months,
    perMonth: noNegativeZero(total / w.months),
    total: noNegativeZero(total),
    ...(w.moneyIn > 0 ? { share: noNegativeZero((total / w.moneyIn) * 100) } : {}),
  };
}

export type CashflowMetrics = BucketTotals & {
  netIncome: number;
  /** Contractual outgoings you cannot stop this month. */
  floor: number;
  /** Floor plus deliberate saving — everything with a standing commitment. */
  committed: number;
  /** Purely discretionary. */
  discretionary: number;
  savingsRate: number;
  savingsBand: SavingsBand;
  /**
   * WHY THERE IS NO SAVINGS RATE, or absent when there is one.
   *
   * `savingsRate` is still a number (0) beside a reason, so arithmetic downstream
   * need not special-case it — and that is exactly why it must not be PRINTED when
   * this is set: 0 here means "unknown", and "0.0% · Below target" is a claim and
   * a judgement made from a month that has not been paid. Every surface that shows
   * the rate reads this first (Cashflow, the Overview, the health score, the API),
   * and `lib/baseline.ts` leaves such a month out of a typical month's average.
   *
   * A STRING, NOT A FLAG, so the next reason has somewhere to go: a month whose
   * income was mostly moves to accounts Khipu does not hold withholds the rate
   * for a reason of its own, and the reader is owed which one
   * (`ownTransfersWithheld`, `lib/own-transfers.ts`).
   */
  savingsWithheld?: string;
  /**
   * What moved to or from accounts Khipu does not hold in this period, gross. Not
   * in the income or the buckets above, so every surface that prints the rate or the
   * surplus names it beside them (`ownTransfersNote`). Absent when there was none.
   */
  ownTransfers?: OwnTransfers;
  /**
   * Whether any income landed, so a share of it can be quoted at all.
   *
   * Every percentage below divides by `netIncome`, and the divide-by-zero
   * guard returned 0 — which is not "unknown", it is a claim. A month still in
   * progress before payday showed "Savings rate 0.0% · Below target" and
   * "Discretionary 0.0%" beside €3,000 of actual discretionary spending. Two
   * false statements, one of them a judgement. The percentages are still 0 so
   * arithmetic downstream does not have to special-case them; this flag is how
   * the UI knows to print an em dash instead.
   */
  hasIncome: boolean;
  floorPct: number;
  committedPct: number;
  discretionaryPct: number;
};

/** The reason a month with no income has no savings rate. A share of nothing is not zero. */
export const NO_INCOME_FOR_RATE =
  "no income landed in this month, so a share of it cannot be stated (this is not a savings rate of zero)";

/**
 * The reason a month that invested more than it earned has no savings rate (ADR-0028).
 *
 * UNDEFINED, NOT LARGE, and not capped at 100% — a cap is a figure nobody
 * measured. The purchase was paid from money already held (a sale outside the
 * switch window, savings, an inheritance), so a share of THIS month's income says
 * nothing about it.
 */
export const INVESTED_MORE_THAN_INCOME =
  "invested more than came in; funded from money already held (this is not a savings rate above 100%)";

/** Whether a month invested more than its income: a cent of slack, because both are rounded sums. */
export const investedAboveIncome = (invest: number, income: number) => income > 0 && invest > income + 0.005;

export function cashflowMetrics(
  period: Period, prefs?: Partial<Preferences>,
): CashflowMetrics {
  const target = prefs?.targetSavingsRate ?? DEFAULT_PREFERENCES.targetSavingsRate;
  const t = bucketTotals(period);
  const netIncome = period.netIncome;
  const savingsRate = netIncome > 0 ? (t.invest / netIncome) * 100 : 0;
  const savingsWithheld = netIncome > 0
    ? ownTransfersWithheld(period.ownTransfers, netIncome)
      ?? (investedAboveIncome(t.invest, netIncome) ? INVESTED_MORE_THAN_INCOME : undefined)
    : NO_INCOME_FOR_RATE;
  const p = (v: number) => (netIncome > 0 ? (v / netIncome) * 100 : 0);
  return {
    ...t,
    netIncome,
    floor: t.fixed,
    committed: t.fixed + t.invest,
    discretionary: t.variable,
    savingsRate,
    savingsBand: savingsBand(savingsRate, target),
    ...(savingsWithheld ? { savingsWithheld } : {}),
    ...(period.ownTransfers ? { ownTransfers: period.ownTransfers } : {}),
    hasIncome: netIncome > 0,
    floorPct: p(t.fixed),
    committedPct: p(t.fixed + t.invest),
    discretionaryPct: p(t.variable),
  };
}

/**
 * Categories ranked largest first, with each one's share of total spend.
 *
 * `label` IS WHAT GOES ON THE SCREEN AND `category` IS WHAT ARRIVED (khipu-private#76). A
 * Category with children is listed AS its children, so `Coffee` ranks as
 * `Food & drinks › Coffee` and spend filed on the parent itself ranks as
 * `Food & drinks (direct)` — a flat column holding both a parent and that
 * parent's own child is one a reader adding down would count twice. The
 * original name is kept beside it rather than overwritten because it is the
 * line's identity everywhere else: `budgetVariance` matches a Budget on it when
 * a reconstructed line has no id to match on.
 *
 * THE AMOUNTS AND THE SHARES ARE UNTOUCHED BY THE SUBSTITUTION, and that is the
 * criterion this has to meet rather than merely happen to meet. The rollup
 * already emits one line per Category a Transaction was actually filed on, so
 * there is no regrouping to do here — only a naming. `ranked-leaves.test.ts`
 * compares a nested tree against a flat one row for row and asserts the two
 * differ in nothing but `label`.
 */
export function rankedLines(period: Period, categories: Nestable[]) {
  const spend = bucketTotals(period).spend;
  return [...period.lines]
    .sort((a, b) => b.amount - a.amount)
    .map((l) => ({
      ...l,
      label: leafName(categories, l),
      share: spend > 0 ? (l.amount / spend) * 100 : 0,
    }));
}

/**
 * Spend by bucket, month by month, for the Overview's trend bars.
 *
 * TREE-AGNOSTIC ON PURPOSE, AND THAT IS THE THING TO BE CAREFUL WITH. It adds
 * every line into its own bucket and asks the Category tree nothing, which is
 * correct only because a parent's line carries the spend filed DIRECTLY on it
 * and not its children's. The instant anything upstream emits a rolled-up
 * parent line beside its child lines, this double counts the family — and a
 * stacked bar is the one surface with no rows to add down, so it would simply
 * be taller. `ranked-leaves.test.ts` pins the heights to written-out constants
 * for exactly that reason; deriving them from the fixture would move with the
 * defect.
 *
 * LIFTED OUT OF `signals.ts` UNCHANGED (khipu-private#76) so the selection rules — real
 * months only, oldest first, the last six — can be asserted without a database
 * to hand. `computeOverview` needs a `Scope`; this needs an array.
 *
 * A ZERO INCOME IS UNDEFINED RATHER THAN 0: `MonthlyBars` draws the marker at
 * `income / peak`, and a zero puts a rule along the axis that reads as a
 * measured income of nothing.
 */
export type MonthBar = {
  month: string;
  fixed: number;
  invest: number;
  variable: number;
  income?: number;
  /**
   * Optional, matching `MonthlyBars`' own prop type rather than tightening it.
   * `monthlyBars` always states it; the Overview's fixtures do not have to, and
   * a required flag here would have made this extraction a change to callers
   * that have nothing to do with Categories.
   */
  partial?: boolean;
};

/**
 * How many months the trend shows. Carried over from the inline version rather
 * than rederived, because changing it is a design decision about the card and
 * not part of this extraction. Not a parameter: nothing asks for another number.
 */
const TREND_MONTHS = 6;

export function monthlyBars(periods: Period[], closedThrough?: string): MonthBar[] {
  return periods
    /* The "average" pseudo-period would sit in the middle of a time axis and
       mean nothing there, and an id that is not `YYYY-MM` has no position on
       one at all. */
    .filter((x) => !x.derived && /^\d{4}-\d{2}$/.test(x.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(-TREND_MONTHS)
    .map((x) => {
      const t = { fixed: 0, invest: 0, variable: 0 };
      for (const l of x.lines) t[l.bucket] += l.amount;
      return {
        month: x.id, ...t,
        income: x.netIncome || undefined,
        /* OPEN, NOT "NOT HAND-BUILT". `coverage` is partial for every month
           that has no reconstructed aggregate behind it, which for an importing
           reader is every month — so the chart hatched all of them and the
           hatching meant nothing. Given the baseline's last closed month, a
           month is partial when it comes after it: still running, or short of
           a source that stopped syncing. `lib/baseline.ts`. */
        partial: closedThrough !== undefined ? x.id > closedThrough : x.coverage === "partial",
      };
    });
}

/**
 * The name one spending line goes on a chart or in a list under.
 *
 * EXPORTED FOR khipu-private#76 RATHER THAN REIMPLEMENTED THERE. The Sankey, the ranked list
 * and the Figures table are three renderings of one month, and two labelling
 * rules is how the first two disagree about what `Coffee` is called while the
 * third agrees with neither.
 *
 * A CATEGORY WITH CHILDREN IS DRAWN AS ITS CHILDREN (khipu-private#75), and the rollup
 * already emits a line per Category a Transaction was actually filed on — so
 * the substitution this needs is not a regrouping, it is a naming. `Coffee`
 * becomes `Food & drinks › Coffee`, and the line for spend filed on the parent
 * ITSELF becomes `Food & drinks (direct)` rather than staying `Food & drinks`,
 * which beside its own children reads as the family total and is a fifth of it.
 *
 * ASKED OF THE PARENT WHERE THERE IS ONE, because `leavesFor` answers "how does
 * this Category appear in a flat list of leaves" about a whole family at once:
 * a child's path label only exists inside its parent's answer. Every label on
 * the chart therefore comes from the tree module rather than from string
 * concatenation here, which is the point of that module existing.
 *
 * AND AN UNRESOLVABLE LINE KEEPS THE NAME IT ARRIVED WITH. `categoryId` is
 * optional: a hand-reconstructed month stores a Category as free text typed off
 * a paper statement, and `Uncategorised` and `Into <broker>` are synthesised by
 * the rollup and are not Categories at all. Matching those names to nodes is
 * khipu-private#79's. What this owes them is to leave them be — `leavesFor` returns nothing
 * for an id it cannot find, and taking that literally would erase the line and
 * the money on it.
 */
export function leafName(
  categories: Nestable[],
  line: { category: string; categoryId?: string; reconstructed?: boolean },
): string {
  /* A HAND-TYPED LINE KEEPS THE NAME IT WAS TYPED AS, even now that khipu-private#79 gives it
     an id. If that name is a Parent category the figure is the WHOLE AREA's —
     one number for the month, children included, because that is what the
     person reading a paper statement had. `leavesFor` would call the parent's
     slot "(direct)", which means the opposite: spend filed on the parent RATHER
     than on its children. The totals are right either way, so nothing but a
     reader trusting the label would ever have caught it. */
  if (line.reconstructed) return line.category;

  const row = line.categoryId ? categories.find((c) => c.id === line.categoryId) : undefined;
  if (!row) return line.category;
  return leavesFor(categories, row.parentId ?? row.id).find((l) => l.id === row.id)?.label
    ?? line.category;
}

/**
 * Fold each bucket's long tail into a single "Other" leaf so the Sankey's
 * right-hand column stays readable. Never drops value — the fold always sums.
 *
 * THE FOLD IS ONLY LOSSLESS BECAUSE HEAD AND TAIL PARTITION THE BUCKET, and
 * nothing downstream would notice if they stopped: `Sankey` derives one
 * px-per-euro scale from `group.total` and draws each leaf at
 * `leaf.amount * scale`, so leaves that no longer add up to their bucket
 * misdraw silently rather than throw. `sankey-leaves.test.ts` is where that
 * invariant is actually asserted, against `bucketTotals` as a second opinion.
 *
 * SUBSTITUTED FIRST, FOLDED SECOND, and the order is the whole reason `(n)`
 * means anything. Folding first and renaming the survivors would count
 * Categories while the head displayed leaves, so a parent that became three
 * ribbons would be counted once — and `(n)` exists precisely to tell the reader
 * how much they cannot see.
 */
/**
 * One ribbon on the chart.
 *
 * `family` and `familyLabel` mark a part of a Parent category, which the chart
 * draws as a column of its own — the parent in the third, its parts in the
 * fourth. A leaf carrying neither is an ordinary Category and crosses straight
 * through.
 */
export type Leaf = { name: string; amount: number; family?: string; familyLabel?: string };

const sum = (rows: Array<{ amount: number }>) => rows.reduce((n, r) => n + r.amount, 0);

/**
 * The family a line belongs to — its parent, or itself.
 *
 * A LINE THE TREE CANNOT PLACE IS ITS OWN FAMILY. A reconstructed month carries
 * a name and may carry no id; `Uncategorised` and `Into <broker>` are
 * synthesised and have no Category at all. Each of those is one leaf that
 * belongs with nothing, which is exactly what a family of one means.
 */
function familyOf(categories: Nestable[], line: { category: string; categoryId?: string }): string {
  const row = line.categoryId
    ? categories.find((c) => c.id === line.categoryId)
    : undefined;
  return row ? row.parentId ?? row.id : `name:${line.category}`;
}

export function foldedLeaves(
  period: Period, categories: Nestable[],
  keep = { fixed: 5, invest: 5, variable: 6 },
): Record<string, Leaf[]> {
  const out: Record<string, Leaf[]> = {};
  const lines = period.lines.map((l) => ({
    ...l, name: leafName(categories, l), family: familyOf(categories, l),
  }));

  for (const b of SPEND_BUCKETS) {
    const rows = lines.filter((l) => l.bucket === b).sort((a, c) => c.amount - a.amount);

    /* ONE RIBBON PER FAMILY, RANKED BY WHAT THE FAMILY COMES TO.
     *
     * Reported twice from the app, and the second report is why this is not
     * simply "draw the children too". First: "why can't I see the coffee
     * subcategory?" — the fold ranked LEAVES, so a €120 Coffee lost to a €171
     * Transport and landed in `Other variable` among Insurance and Banking,
     * while its own parent was drawn two rows above it. Ranking leaves asserts
     * a child is a peer of whatever else happens to be small, which is the one
     * relationship the tree exists to deny.
     *
     * Then, with every child drawn beside its parent: "I now see it, but it's
     * not cool right." Also fair — the children were peers of their parent, in
     * one flat column, so the tree was still not on the chart.
     *
     * So: the fold ranks FAMILIES, and a family that has parts is always split.
     * What the ranking protects is the family's total — a €120 Coffee is kept
     * or folded on the strength of the €600 Food & drinks it belongs to, never
     * on its own — and the chart draws the split as a column of its own rather
     * than as more rows in the crowded one.
     */
    const families = new Map<string, typeof rows>();
    for (const r of rows) families.set(r.family, [...(families.get(r.family) ?? []), r]);

    const ranked = [...families.entries()]
      .map(([family, parts]) => ({ family, parts, total: sum(parts) }))
      .sort((a, c) => c.total - a.total);

    const draw = (f: { family: string; parts: typeof rows; total: number }): Leaf[] => {
      const familyLabel = pathLabel(categories, f.family);

      /* A FAMILY OF ONE IS JUST A CATEGORY. Where that one part is the PARENT,
         it is not "direct" either — `(direct)` earns its place only beside the
         children it is being distinguished from. Alone it labels a contrast the
         reader cannot see, and reads as a defect. */
      if (f.parts.length === 1) {
        const only = f.parts[0]!;
        const alone = only.categoryId === f.family && familyLabel ? familyLabel : only.name;
        return [{ name: alone, amount: only.amount }];
      }

      /* Each part carries its parent's name, which is what lets the chart draw
         the family as a node of its own and flow the parts out of it. */
      return f.parts.map((r) => ({
        name: r.name, amount: r.amount, family: f.family,
        familyLabel: familyLabel || f.parts[0]!.name,
      }));
    };

    const head = ranked.slice(0, keep[b]).flatMap(draw);
    /* THE COUNT IS RIBBONS, NOT FAMILIES. What a reader is told is how many
       rows they cannot see, and a family of two that folded hid two. */
    const tail = ranked.slice(keep[b]).flatMap((f) => f.parts);

    out[b] = head;
    if (tail.length) {
      out[b].push({
        name: `Other ${b === "invest" ? "investment" : b} (${tail.length})`,
        amount: sum(tail),
      });
    }
  }
  return out;
}

/* ------------------------------ net worth -------------------------------- */

/**
 * A price older than this many CALENDAR days is named beside net worth as stale.
 *
 * Five covers a weekend plus a holiday: a Friday close read on the Wednesday after
 * a Monday holiday is still the latest close that exists, and a warning that fires
 * on every ordinary Monday is one the reader learns to ignore (the same argument as
 * the Portfolio hero's two-trading-day threshold, in calendar terms because this
 * runs in a pure selector with no exchange calendar).
 */
export const STALE_PRICE_DAYS = 5;

export type NetWorth = {
  liquid: number;
  /** COST, where it is known, plus broker cash: the wire's `investments_cost_basis`. Null when no
      position's cost is. Net worth counts `investmentsValue`. */
  investments: number | null;
  /** The invested positions whose cost is unknown (`isCostUnknown`), which `investments` leaves out. */
  costUnknownPositions: string[];
  property: number;
  pensions: number;
  assets: number;
  liabilities: number;
  net: number;
  /** Liabilities as a share of gross assets. Above ~50% is leveraged. */
  leverageRatio: number;
  /**
   * Everything left out of the totals because no exchange rate was available.
   *
   * Accounts AND properties AND loans. A €200 foreign account dropping out is a
   * footnote; a property is most of somebody's net worth, so it has to be named
   * here as well as on the property itself — discoverable from either end.
   */
  unconvertible: Array<{ name: string; currency: string; balance: number }>;
  /**
   * Accounts inside these totals whose balance Khipu worked out rather than read.
   *
   * THE MIRROR OF `unconvertible`, AND IT EARNS ITS PLACE BY THE SAME ARGUMENT.
   * That field exists because "a total that left something out must say so"; this
   * one exists because a total that took something IN on the app's own authority
   * has to say so too. Trade Republic's export has no balance column, so part
   * of a reader's net worth is now a sum of that account's transactions rather than
   * a figure any institution ever stated — see `lib/balances.ts` for the four
   * preconditions that make that defensible, and for why refusing was the
   * alternative rather than a smaller number.
   *
   * NAMED, NOT COUNTED, like `unconvertible` beside it: which account it is
   * decides whether a reader believes it.
   */
  derived: Array<{ name: string; currency: string; balance: number; bucket: NetWorthBucket }>;
  /**
   * Accounts that would be in the totals but have no known balance, left out of them.
   *
   * THE THIRD OF THE SET, AND THE ONE THAT USED TO BE INVISIBLE. `unconvertible`
   * is "known, but not in this currency we can sum"; `derived` is "in, on Khipu's
   * authority"; this is "not known at all". It was summed as a `0` and so read as
   * an account that held nothing, which no total, notice or test could tell from
   * one that did. The total here is of what IS known, and this list is what it
   * must be read with: it is never empty by accident, because it is built from
   * `balanceWithheld`, which the read model sets only when no reported or
   * derived balance exists.
   *
   * WHY EXCLUDED AND NOT KEPT AT ZERO AND FLAGGED. The two give the same
   * number; they differ in what the structure claims. A zero with a flag says "this
   * account holds nothing, but see the note", and any consumer that ignores the
   * flag (the API's totals, the runway, an agent) passes on a complete-looking
   * figure. A list that is not in the sum and carries no amount cannot be read as
   * a balance by anything.
   *
   * `reason` is the bank's own account of why, when its Connection recorded one.
   * `bucket` is where the balance would have been counted.
   */
  unvalued: Array<{ name: string; currency: string; reason: string; bucket: NetWorthBucket }>;
  /**
   * `investments` at market value, or null while any position in it is unpriced.
   *
   * THE SIBLING OF `investments`, WHICH IS COST. `value` on a holding is cost
   * basis and this total sums it; the public API states both side by side so a
   * reader never takes one for the other. NULL, NOT A PARTIAL SUM: a market value
   * over some of the positions, set beside a cost over all of them, is a gain
   * figure that is simply wrong (AGENTS.md, "Never show a number you cannot
   * defend"). Brokerage cash is already money and counts at face value.
   */
  investmentsMarketValue: number | null;
  /** Positions in `investments` with no market price; why the figure above is null. */
  unpricedPositions: number;
  /**
   * What `assets` and `net` actually count for investments: per position, the
   * market value where one is priced, else that position's cost, plus brokerage
   * cash at face value.
   *
   * WHY A THIRD FIGURE BESIDE THE OTHER TWO. `investments` (cost) understated net
   * worth by every unrealised gain, and `investmentsMarketValue` is withheld
   * whenever one position is unpriced, so a reader with one unpriced fund got no
   * market figure at all. A per-position fallback is a mixed basis, and a mixed
   * basis is only defensible when it SAYS so: `investmentsBasis` and the two lists
   * below are how it does.
   */
  investmentsValue: number;
  /** The brokerage cash inside `investmentsValue` — named so a breakdown can show it. */
  brokerCash: number;
  /** "market" when every position is priced; "mixed" when any is held at cost. */
  investmentsBasis: "market" | "mixed";
  /** Positions counted at cost because no market price is stored (market value absent or <= 0). */
  costFallbackPositions: string[];
  /** Priced positions whose price is older than `STALE_PRICE_DAYS`. */
  stalePositions: Array<{ name: string; asOf: string }>;
  /** The oldest provider price date behind the total: a sum is only as current as its stalest term. */
  oldestPriceDate?: string;
};

/** Which total a balance entered, so a figure can name what it was built from. */
export type NetWorthBucket = "liquid" | "investments" | "pensions";

/* THE SET MOVED TO `lib/schema.ts`, beside the vocabulary and the three classes
   it partitions. It was defined here while this was the only file asking; a second
   caller — `lib/balances.ts`, deciding which accounts can have a balance worked
   out from their own rows — made it a shared claim about what a kind MEANS rather
   than a local filter. The reasoning it carried is there now.

   THE BROKERAGE FILTER AND `PENSION_ACCOUNT_KINDS` ARE STILL HERE, and still the
   other two places a balance is classified: both are about how a balance ENTERS a
   total, which is this module's question and not the vocabulary's. */

/* ---------------------------------------------------------------------------
   SUMMING ACCOUNTS IS A CURRENCY QUESTION, and it was being answered "1".

   Every total below used `a.balance`, which is the account's own currency —
   so a dollar account was added to a euro figure as though the rate were one,
   overstating net worth by roughly 12% of those balances with nothing on
   screen to suggest anything was wrong.

   `baseBalance` is the converted figure, and it is NULL when no rate exists.
   Null is excluded from the total and counted separately, because the two
   honest answers to "what is this worth in euros" are a number and "I do not
   know" — and quietly substituting the unconverted amount is how the original
   bug would come back wearing a new name.
--------------------------------------------------------------------------- */

/** Total in the reporting currency, plus what had to be left out of it. */
export function sumInBase(accounts: FinanceData["accounts"]) {
  let total = 0;
  const unconvertible: FinanceData["accounts"] = [];
  /* COLLECTED HERE RATHER THAN AT THE CALL SITES, because this is the function
     that decides what is IN a total — so it is the only place that can say what
     the total was built from without a second walk that could disagree with it.
     Only accounts that actually reached the sum are named: a derived balance with
     no exchange rate is already named as unconvertible, and saying it twice would
     imply two problems. */
  const derived: FinanceData["accounts"] = [];
  /* AN ACCOUNT NOBODY HAS A BALANCE FOR IS LEFT OUT, NOT COUNTED AS NOTHING.
     Its `baseBalance` is the placeholder `0` the read model carries so every
     other reader keeps a number, and adding it would be arithmetically a no-op
     and semantically a claim: "this account holds nothing". Skipping it says what
     is true, that the total is of the accounts whose balance is known, and the
     list is how the caller names the rest beside the total. An unconvertible
     account is named as that first: with no rate, the rate is what stops it. */
  const unvalued: FinanceData["accounts"] = [];
  for (const a of accounts) {
    if (a.baseBalance == null) unconvertible.push(a);
    else if (a.balanceWithheld !== undefined) unvalued.push(a);
    else {
      total += a.baseBalance;
      if (a.balanceSource === "derived") derived.push(a);
    }
  }
  return { total, unconvertible, derived, unvalued };
}

/* ---------------------------------------------------------------------------
   WHICH BUCKET A HOLDING BELONGS TO IS A PROPERTY OF THE ACCOUNT HOLDING IT.

   This summed every holding into `investments` regardless, and separately summed
   every pension record. So a Funded pension — one whose contents can be seen,
   held as Holdings in an account of its own — landed in Investments, and a
   reader who had also recorded a Reported pension saw the same money in the
   total twice. Both halves individually plausible; only `assets` showed it.

   It is the Coin custody problem with the mechanism missing. `custody` made the
   double count structurally impossible by being in neither set. Pension had the
   intent written into `schema.ts` — "a pension is valued from its own record" —
   and nothing enforcing it, so holdings walked straight past the comment.

   AND IT WAS WRONG EVEN WITH NO PENSION RECORD AT ALL, which is the half that
   affects more readers: a fund-based pension was labelled Investments, on the
   page whose whole subject is what kind of thing you own.
--------------------------------------------------------------------------- */

/**
 * Accounts of this kind hold retirement provision rather than investments.
 *
 * NOT NAMED "PROVISION", because `GLOSSARY.md` gives that word to **State
 * provision** — the one thing that must NEVER reach net worth. A bucket in this
 * function called `provision` would read as the place it belongs.
 *
 * A NOTE FOR WHOEVER WRITES THE FIRST PENSION ADAPTER: this treats an account's
 * balance the way brokerage cash is treated — money that has landed and not yet
 * bought anything. An importer that writes the whole policy value into the
 * balance AND its funds as holdings would double count inside a single account,
 * and nothing here can tell the two apart.
 */
export const PENSION_ACCOUNT_KINDS = new Set(["pension"]);

/**
 * THE PORTFOLIO IS WHAT THE READER CAN BUY, SELL AND REBALANCE, SO A FUNDED
 * PENSION'S FUNDS ARE NOT IN IT (khipu-private#62).
 *
 * The decision khipu-private#57 deferred until a pension existed to see it with. `netWorth`
 * already files those funds under Pensions; leaving them in the Portfolio put
 * the same money in two places under two names — the total, the allocation, the
 * concentration figures and the advice all read a pot the reader cannot touch.
 * Wrapped money is locked until retirement, so counting it as an allocation
 * choice would also make "you hold 60% equities" a statement about a pot they
 * cannot move. The pension is shown where it belongs, in Net worth and the
 * Retirement reading, and the Portfolio says nothing about it.
 *
 * A holding with no account stays in the portfolio, as in `netWorth`.
 * Every analysis of "the portfolio" takes its holdings from here.
 */
export function portfolioHoldings<H extends { accountId?: string }>(
  d: { accounts: Array<{ id: string; kind: string }>; holdings: H[] },
): H[] {
  const pension = new Set(
    d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind)).map((a) => a.id),
  );
  return d.holdings.filter((h) => h.accountId === undefined || !pension.has(h.accountId));
}

/** Whole calendar days from `from` to `to`, both ISO dates (UTC midnight, so DST cannot skew it). */
const calendarDaysBetween = (from: string, to: string) =>
  Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * `today` is a parameter so staleness is a pure function of its inputs; callers
 * that do not care get the current UTC date.
 */
export function netWorth(d: FinanceData, today = new Date().toISOString().slice(0, 10)): NetWorth {
  /* GROUPED ONCE, NOT PER ACCOUNT: it was rebuilt inside the `unvalued` filter below, a walk of
     every holding for each account that filter looked at. */
  const held = positionsByAccount(d.holdings);
  const liquidSum = sumInBase(d.accounts.filter((a) => LIQUID_KINDS.has(a.kind)));
  const brokerSum = sumInBase(d.accounts.filter((a) => a.kind === "brokerage"));
  /* CASH INSIDE A PENSION IS UNINVESTED MONEY IN THE WRAPPER, and it is counted
     for the same reason brokerage cash is: a contribution that has landed but
     not yet bought anything is still the reader's money. It was in neither set
     before, so it reached no total at all — an understatement, which is the
     quieter of the two failures and the harder to notice. It is NOT liquid: it
     cannot be spent without unwinding the pension. */
  const pensionSum = sumInBase(d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind)));

  const pensionAccounts = new Set(
    d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind)).map((a) => a.id),
  );
  /* A HOLDING WITH NO ACCOUNT STAYS AN INVESTMENT. `accountId` is optional in
     the read model, and dropping such a holding would quietly shrink net worth —
     worse than leaving it in the bucket it has always been in. */
  const heldInPension = (h: FinanceData["holdings"][number]) =>
    h.accountId !== undefined && pensionAccounts.has(h.accountId);

  const liquid = liquidSum.total;
  const brokerCash = brokerSum.total;
  const investedHoldings = d.holdings.filter((h) => !heldInPension(h));
  const costUnknown = investedHoldings.filter(isCostUnknown);
  const investments = costUnknown.length > 0 && costUnknown.length === investedHoldings.length ? null
    : investedHoldings.reduce((s, h) => s + (isCostUnknown(h) ? 0 : h.value), 0) + brokerCash;
  /* Provider zero means no quote; a manual zero records a worthless position.
     Portfolio and net worth must apply the same rule. */
  const unpricedPositions = investedHoldings.filter((h) => !isPriced(h)).length;
  const investmentsMarketValue = unpricedPositions > 0 ? null
    : investedHoldings.reduce((s, h) => s + (h.marketValue ?? 0), 0) + brokerCash;
  /* PER POSITION: market value where priced, else THAT position's cost. A position without a price is
     At cost (what was paid), and every fallback is named in `costFallbackPositions`, so the mix is never silent. */
  const effective = (h: FinanceData["holdings"][number]) => (isPriced(h) ? h.marketValue! : h.value);
  const investmentsValue = investedHoldings.reduce((s, h) => s + effective(h), 0) + brokerCash;
  const fundedPensions = d.holdings.filter(heldInPension)
    .reduce((s, h) => s + effective(h), 0) + pensionSum.total;
  /* OVER EVERY HOLDING IN THE TOTAL, pension funds included, because `assets` is
     built from all of them. Provider stamps only for staleness and the oldest
     date: a hand-entered valuation is never restamped, so counting it would
     keep a warning lit that nothing can clear (`Portfolio.tsx` § PROVIDER STAMPS
     ONLY makes the same argument). A priced holding with no stamp has an unknown
     age, which is not the same as an old one, so it is left out of both. */
  const costFallbackPositions = d.holdings.filter((h) => !isPriced(h)).map((h) => h.name);
  const stamped = d.holdings
    .filter((h) => isPriced(h) && h.marketValueSource !== "manual" && h.marketValueAsOf)
    .map((h) => ({ name: h.name, asOf: h.marketValueAsOf! }));
  const stalePositions = stamped.filter((p) => calendarDaysBetween(p.asOf, today) > STALE_PRICE_DAYS);
  const oldestPriceDate = stamped.map((p) => p.asOf).sort()[0];
  /* COST BY DEFAULT, and a valuation only when the reader has explicitly chosen
     one that is admissible — a surveyor's report or a comparable sale, never a
     model's estimate. What a property cost is a fact, checkable against the
     transactions that paid it; what it might fetch is a claim. `valueBasis`
     travels with the figure so no screen can show the total without being able
     to say which of the two it is. See lib/property. */
  const property = d.properties.reduce((s, p) => s + (p.baseValue ?? 0), 0);
  /* BOTH KINDS OF PENSION, IN ONE FIGURE — AND THEY ARE NOT THE SAME BASIS.
     A Funded pension is summed from `value`, which is cost until something
     prices it, exactly as `investments` above is. A Reported pension is the
     current value its provider published. Adding them gives one provision
     figure a balance sheet can use, and the non-negotiable about never
     conflating cost with market value is why that is said out loud here rather
     than left for somebody to infer: this total is as priced as the underlying
     holdings are, and no more.

     KNOWN AND NOT FIXED HERE. Making it exact means either pricing pension
     holdings differently from every other holding — two bases in one function —
     or surfacing the split so a reader can see which half is which. The second
     is the right answer and it belongs to the Retirement reading (khipu-private#60), which is
     the first surface with anywhere to put it.

     NOR CAN THIS DETECT ONE PLAN RECORDED TWICE. Nothing links a pension account
     to a pension record, so a reader who enters the same policy as both gets
     both counted. Matching them on name would be a guess about somebody's money.
     `GLOSSARY.md` draws the line instead — a Reported pension is provision whose
     contents CANNOT be seen, so a plan with holdings should not have one. */
  const pensions = fundedPensions + d.pensions.reduce((s, p) => s + p.currentValue, 0);
  const assets = liquid + investmentsValue + property + pensions;
  /* WHAT IS OWED TODAY, not what was borrowed. This summed each loan's ORIGINAL
     principal, so somebody five years into a mortgage had their debt overstated
     and their net worth understated by every repayment they had made. The
     balance now comes from the amortisation schedule in lib/property. */
  const liabilities = d.loans.reduce((s, l) => s + (l.baseOutstanding ?? 0), 0);
  return {
    liquid, investments, property, pensions, assets, liabilities,
    net: assets - liabilities,
    leverageRatio: assets > 0 ? (liabilities / assets) * 100 : 0,
    // Named so a view cannot show the total without being able to see that
    // something was left out of it.
    unconvertible: [
      /* PENSION ACCOUNTS JOIN THIS LIST because they now reach a total. While
         they were in no bucket there was nothing for a missing rate to be
         missing FROM, so they were never named — counting them is what makes
         naming them necessary. */
      ...[...liquidSum.unconvertible, ...brokerSum.unconvertible, ...pensionSum.unconvertible]
        .map((a) => ({ name: a.name, currency: a.currency, balance: a.balance })),
      ...d.properties.filter((p) => p.baseValue == null)
        .map((p) => ({ name: p.name, currency: p.currency, balance: p.value })),
      ...d.loans.filter((l) => l.baseOutstanding == null && l.outstanding > 0)
        .map((l) => ({ name: l.name, currency: l.currency, balance: l.outstanding })),
    ],
    /* THE SAME THREE BUCKETS, because a derived balance can turn up in any of
       them: a brokerage cash account is liquid, and nothing stops a pension
       provider having an export with no balance column either. */
    derived: [
      ...liquidSum.derived.map((a) => ({ a, bucket: "liquid" as const })),
      ...brokerSum.derived.map((a) => ({ a, bucket: "investments" as const })),
      ...pensionSum.derived.map((a) => ({ a, bucket: "pensions" as const })),
    ].map(({ a, bucket }) => ({ name: a.name, currency: a.currency, balance: a.balance, bucket })),
    /* AN ACCOUNT WHOSE POSITIONS ARE IN THE TOTAL IS NOT "NOT IN THESE TOTALS". A brokerage export with
       no balance column has no known CASH, but its holdings are summed into `investmentsValue` above, so
       naming the account as left out contradicted the figure beside it (the audit found exactly that).
       What is still unknown about it, the cash, is stated on its row in the Accounts list, where the
       positions it does hold are stated too. An account with no positions has nothing in the total, and
       stays named. */
    unvalued: [
      ...liquidSum.unvalued.map((a) => ({ a, bucket: "liquid" as const })),
      ...brokerSum.unvalued.map((a) => ({ a, bucket: "investments" as const })),
      ...pensionSum.unvalued.map((a) => ({ a, bucket: "pensions" as const })),
    ].filter(({ a }) => !held.has(a.id)).map(({ a, bucket }) => ({ name: a.name, currency: a.currency, reason: a.balanceWithheld!, bucket })),
    investmentsMarketValue,
    unpricedPositions,
    investmentsValue, brokerCash,
    costUnknownPositions: costUnknown.map((h) => h.name),
    investmentsBasis: costFallbackPositions.length > 0 ? "mixed" : "market",
    costFallbackPositions,
    stalePositions,
    oldestPriceDate,
  };
}

/** The entry that names a negative balance at a broker, so it is not netted into Cash. */
export const BROKER_DEBIT_LABEL = "Broker debit";

/**
 * What the reader owns, by kind: the Overview donut and the health score's
 * Spread check read this one list, so they cannot disagree about what is held.
 *
 * It sums to `netWorth().assets`. Brokerage cash is filed under Cash, not as a
 * class of its own: Spread counts classes at 5% of gross assets, and a cash
 * balance at a broker is the same kind of thing as a cash account, so counting
 * it twice would credit a reader for diversification they do not have.
 *
 * A NEGATIVE BALANCE AT A BROKER IS NAMED, NOT NETTED. Netted into Cash it could
 * leave Cash below zero, which a donut cannot draw, and the filter then dropped
 * the slice and the list summed to MORE than gross assets (100 in a current
 * account, -120 at a broker and 1,000 of holdings is 980, not 1,000). Kept apart,
 * the real cash stays a real slice, the debit is one negative entry, and the list
 * still sums to net worth's figure. Consumers that draw only positive parts leave
 * it out of the ring and say it beside it; Spread counts no class from it.
 */
export function ownedByKind(
  nw: Pick<NetWorth, "liquid" | "brokerCash" | "property" | "pensions">,
  byAssetClass: ReadonlyArray<{ label: string; value: number }>,
): Array<{ label: string; value: number }> {
  return [
    { label: "Cash", value: nw.liquid + Math.max(nw.brokerCash, 0) },
    { label: "Property", value: nw.property },
    { label: "Pension", value: nw.pensions },
    ...byAssetClass.map((a) => ({ label: a.label, value: a.value })),
    { label: BROKER_DEBIT_LABEL, value: Math.min(nw.brokerCash, 0) },
  ].filter((x) => x.value !== 0);
}

/** Months of committed outgoings covered by liquid assets. */
export function emergencyRunway(
  d: FinanceData, committedMonthly: number, prefs?: Partial<Preferences>,
) {
  const { total: liquid, unvalued } = sumInBase(d.accounts.filter((a) => LIQUID_KINDS.has(a.kind)));
  /* UNDEFINED, NOT ZERO, WITH NOTHING COMMITTED. This was `: 0`, and a
     six-figure balance then read "covers 0.0 months — a gap of €0", flagged
     amber, on a month whose committed spend simply had not arrived yet. Nothing
     to divide by is not an empty emergency fund; the type now makes every
     caller say which it is showing. */
  const months = committedMonthly > 0 ? liquid / committedMonthly : undefined;
  const target = prefs?.emergencyMonths ?? DEFAULT_PREFERENCES.emergencyMonths;
  /* THE LIQUID ACCOUNTS NOBODY HAS A BALANCE FOR, which `liquid` leaves out (`sumInBase`). The months are of what
     is known, and a caller must say so beside them, as net worth does (`NetWorth.unvalued`): a runway that reads as
     complete over a total that is not is the quiet kind of wrong this product exists to avoid. */
  return {
    liquid, months, target, ok: months !== undefined && months >= target,
    unvalued: unvalued.map((a) => ({ name: a.name, currency: a.currency, reason: a.balanceWithheld! })),
  };
}

/** Cash earning below the threshold, with the annual yield being given up. */
export function idleCash(d: FinanceData, prefs?: Partial<Preferences>) {
  const threshold = prefs?.idleCashRate ?? DEFAULT_PREFERENCES.idleCashRate;
  const benchmarkRate = prefs?.cashBenchmarkRate ?? DEFAULT_PREFERENCES.cashBenchmarkRate;
  /* AN ACCOUNT WITH NOTHING IN IT IS NOT CASH EARNING NOTHING.
     The filter was on kind and rate alone, so every empty liquid account
     qualified — contributing zero to `total` and zero to `forgone`, and one to
     the COUNT. Found in testing: the finding named several times more
     accounts than held any money, and the finding's own evidence line
     opened with an account holding nothing. A claim whose first supporting fact is a zero
     is a claim the reader stops believing.

     SORTED BY BALANCE, DESCENDING, for the same reason: the provenance list is
     truncated for display, so its order decides which accounts a reader is
     shown. Largest first means the three they see are the three the figure is
     mostly made of. */
  /* A RATE THE READER NEVER ENTERED IS NOT A RATE OF ZERO. This was
     `(a.interestRate ?? 0) < threshold`, so a savings account with no rate set
     counted its whole balance as "earning nothing" and the forgone yield was
     that balance times the benchmark — a figure about money given up, built on
     an input nobody stated. An account with NO rate is listed apart (`unrated`)
     so a surface can say "rate not set" and ask for it; it adds nothing to
     `total` or `forgone`. A rate of 0 is a stated rate and counts. */
  const liquid = d.accounts
    .filter((a) => LIQUID_KINDS.has(a.kind) && (a.baseBalance ?? 0) > 0)
    .sort((a, b) => (b.baseBalance ?? 0) - (a.baseBalance ?? 0));
  const idle = liquid.filter((a) => a.interestRate != null && a.interestRate < threshold);
  const unrated = liquid.filter((a) => a.interestRate == null);
  const { total } = sumInBase(idle);
  const { total: unratedTotal } = sumInBase(unrated);
  const forgone = idle.reduce(
    (s, a) => s + (a.baseBalance ?? 0) * ((benchmarkRate - a.interestRate!) / 100),
    0,
  );
  return { accounts: idle, total, forgone, threshold, benchmarkRate, unrated, unratedTotal };
}

/* ------------------------------- budgets --------------------------------- */

/**
 * What each Budget was spent against, in one month.
 *
 * A PARENT'S BUDGET IS A CAP ON ITS WHOLE AREA (khipu-private#77), so the lines filed on its
 * Subcategories count against it alongside the ones filed directly on it —
 * `descendantIds` includes the id itself, which is exactly that pair. Matching a
 * parent on its own id alone reported €40 against a €600 cap and drew the bar at
 * 7%, when the area had in fact spent €400.
 *
 * `categories` IS OPTIONAL AND ITS ABSENCE MUST NOT MOVE A FIGURE. Not every
 * caller has the tree to hand, and a database with no Subcategories — which is
 * nearly all of them — has to produce the identical answer either way: with no
 * children, `descendantIds` is `[id]` and the filter below is the one that was
 * always here.
 */
export function budgetVariance(period: Period, budgets: Budget[], categories: Nestable[] = []) {
  return budgets
    .map((b) => {
      const ids = new Set(
        categories.some((c) => c.id === b.categoryId)
          ? descendantIds(categories, b.categoryId)
          : [b.categoryId],
      );
      /* Match on the CATEGORY, falling back to its name.
         A derived line carries the id, so a rename cannot detach the budget.
         A reconstructed line has only a name, and matching it by name is the
         best available — stated here rather than left to be discovered. The
         fallback cannot roll up: a name is not a node, which is khipu-private#79's problem
         and not one this can quietly guess its way around. */
      const actual = period.lines
        .filter((l) => (l.categoryId ? ids.has(l.categoryId) : l.category === b.category))
        .reduce((s, l) => s + l.amount, 0);
      return { ...b, actual, delta: actual - b.monthly, over: actual > b.monthly };
    })
    .sort((a, b) => b.delta - a.delta);
}

/* ------------------------------ accounts --------------------------------- */

/* ---------------------------------------------------------------------------
   THE NET WORTH ACCOUNT LIST: each group's balance is what net worth COUNTS for it.

   `accountsByKind` summed the cash balance alone, so a brokerage group read €0 and "no balance recorded"
   while its positions were in the total above as Investments (the audit's finding). A row is now its cash
   plus the positions it holds, and a figure that is not there says why:

     - cash known: the cash balance, with the positions stated beside it
     - cash withheld, positions held: the positions' value, with the cash gap stated
     - cash withheld, no positions: a withheld reason, never a zero

   A group totals in the reporting currency (`baseBalance`) over the rows that have a figure, and is
   withheld only when none does: a sum of nothing is not zero owed. A row with no rate is counted
   separately rather than summed at par, as `sumInBase` does.
--------------------------------------------------------------------------- */
export type AccountRow = {
  account: Account;
  /** What the account holds besides cash, valued as net worth values it. */
  positions: AccountPositions | null;
  /** Cash is known: no `balanceWithheld`. False means the row's cash is a gap in the data. */
  cashKnown: boolean;
};
export type AccountGroup = {
  kind: AccountKind;
  items: AccountRow[];
  /** The reporting-currency total of what is known, or why there is none. Never both. */
  total: { value: number } | { withheld: string };
  /** Rows whose cash is not in `total`, so the group can say it is of what is known. */
  cashUnknown: number;
};
export function accountGroups(d: Pick<FinanceData, "accounts" | "holdings">): AccountGroup[] {
  const held = positionsByAccount(d.holdings);
  const groups = new Map<AccountKind, AccountRow[]>();
  for (const account of d.accounts) {
    const row: AccountRow = {
      account, positions: held.get(account.id) ?? null, cashKnown: account.balanceWithheld === undefined,
    };
    groups.set(account.kind, [...(groups.get(account.kind) ?? []), row]);
  }
  return [...groups.entries()].map(([kind, rows]) => {
    let value = 0;
    let counted = 0;
    const reasons: string[] = [];
    for (const r of rows) {
      const cash = r.cashKnown && r.account.baseBalance != null ? r.account.baseBalance : null;
      if (cash !== null) value += cash;
      if (r.positions) value += r.positions.value;
      if (cash !== null || r.positions) counted++;
      else if (r.account.balanceWithheld !== undefined) reasons.push(r.account.balanceWithheld);
      else reasons.push(`no ${r.account.currency} exchange rate is available`);
    }
    const sortKey = (r: AccountRow) => (r.account.baseBalance ?? r.account.balance) + (r.positions?.value ?? 0);
    return {
      kind,
      items: rows.sort((x, y) => sortKey(y) - sortKey(x)),
      total: counted > 0 ? { value } : {
        withheld: [...new Set(reasons)].join(" ") || "no balance is known for the accounts in it",
      },
      cashUnknown: rows.filter((r) => !r.cashKnown).length,
    };
  });
}
