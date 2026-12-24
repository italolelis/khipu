import { ownTransfersWithheld, type OwnTransfers } from "@/lib/own-transfers";
import { cashflowMetrics, investedAboveIncome, type CashflowMetrics } from "@/lib/selectors";
import type { Preferences } from "@/lib/preferences";
import type { Period } from "@/lib/schema";
import { isoDay } from "@/lib/iso-day";

/* ---------------------------------------------------------------------------
   The months the headline figures are measured over, and why those.

   ONE DEFINITION, BECAUSE THERE WERE THREE COPIES OF A WRONG ONE. The overview,
   the findings engine and Net worth each picked "the newest month with full
   coverage, else the newest month". A month is only "full" when a hand-built
   aggregate sits behind it — `db/rollup.ts` marks every transaction-only month
   partial — so for anyone who imports, the fallback always won and the newest
   month was the RUNNING one. The home screen printed a three-day month's
   surplus, a 0% savings rate and a zero-month runway as facts, and the
   findings under it were judged against the same three days.

   A MONTH IS CLOSED WHEN IT HAS ENDED AND EVERY API SOURCE HAS SYNCED PAST IT.
   The second half is the one nobody would think to write: a bank whose sync
   broke on the 15th leaves the rest of that month without its transactions,
   and averaging that month in reports a gap in the DATA as a change in the
   FINANCES — less spent, or less earned. So the source that holds the baseline
   back is named, and the overview says so beside the figures.

   A TYPICAL MONTH OF THREE, NOT THE LATEST ONE. One month is lumpy — an annual
   insurance premium, a holiday, a bonus — and the tiles on the home screen are
   a reading of how things stand, not of what happened in August. Typical means
   the median, for the reason given where it is computed.

   File sources (a CSV, a PDF) have no sync to be behind, so they cannot hold a
   month open; what they cover is the import page's question, not this one's.
--------------------------------------------------------------------------- */

/** How many closed months the headline figures average over. */
export const BASELINE_MONTHS = 3;

/**
 * Days without a sync before a working API source counts as a gap.
 *
 * Seven. A Source syncs only when the reader presses Sync (ADR-0017), so a week
 * means nobody pressed it or the source quietly stopped — either way the
 * figures have aged, and saying so costs one line.
 */
export const STALE_DAYS = 7;

export type SourceSync = {
  sourceId: string;
  /** What the reader calls it: the adapter's name. */
  name: string;
  /** Epoch SECONDS, as the connections table stores it. Null: never synced. */
  lastSyncedAt: number | null;
  /** The connection's last attempt failed. */
  failing: boolean;
};

export type Baseline = {
  /** The closed months the typical month is made of, newest first, at most `BASELINE_MONTHS`: those with income. */
  months: string[];
  /** A typical month of `months` — the median of each; absent when there are none. */
  metrics?: CashflowMetrics;
  /** The source whose last sync stops the baseline before last month, if any. */
  heldBackBy?: { name: string; since: string };
  /** The newest closed month: every month after it is still open or short. */
  closedThrough?: string;
  /**
   * Totals over up to twelve closed months — what the health score's flow
   * checks read. A YEAR, NOT A TYPICAL MONTH: a bonus that was saved is real
   * saving, and the median that steadies a gauge would discard it.
   */
  year?: YearTotals;
};

export type YearTotals = {
  /**
   * How many months the sums below are over: the months of `ids` less those whose
   * savings rate is withheld for their own-name legs (`ownGapMonths`), because a
   * month's income that is mostly money moved to an account Khipu does not hold
   * would put a share on the total that nothing supports.
   */
  months: number;
  /** The month ids the totals cover, newest first. Every month asked for, withheld or not. */
  ids: string[];
  income: number; fixed: number; variable: number; invest: number;
  /** Of those months, how many had any investing at all. */
  investedMonths: number;
  /**
   * What these months' share trades sold over and above what they bought. Absent
   * when none did. Not income and not saving — the investing above is already net
   * of it — and named beside every savings rate so a quiet month is not mistaken
   * for one in which nothing was traded (`lib/net-sales.ts`).
   */
  netSales?: number;
  /**
   * What moved to or from accounts Khipu does not hold across ALL of `ids`, withheld
   * months included — they are where most of it is. Absent when nothing did. Named
   * beside every rate (`lib/own-transfers.ts`).
   */
  ownTransfers?: OwnTransfers;
  /** Months of `ids` left out of the sums above for that gap. Absent when none were. */
  ownGapMonths?: number;
  /**
   * Months of `ids` that no spending source reaches (`Period.noSpendingData`), left
   * out of the sums above and of `months`. A gap in the DATA: dividing by them would
   * read months nothing was imported for as months nothing was spent. Absent when none.
   */
  uncoveredMonths?: number;
};

/**
 * Income and the three buckets, summed over these months.
 *
 * THE ONE DEFINITION OF A WINDOW'S TOTALS: the score's year is summed with it,
 * and so is any window the overview's timeframe picks (`lib/overview-period.ts`),
 * so a window covering the score's months cannot add them up differently. Here,
 * beside the score, because the score is what owns the definition.
 */
export function totalsOfMonths(
  months: Array<{
    month: string; income: number; fixed: number; variable: number; invest: number; netSales?: number;
    ownTransfers?: OwnTransfers;
    /** No spending source reaches the month: it is not in the sums, and not in what they divide by. */
    uncovered?: boolean;
  }>,
): YearTotals {
  const netSales = months.reduce((n, m) => n + (m.netSales ?? 0), 0);
  /* A MONTH WHOSE RATE IS WITHHELD FOR ITS OWN-NAME LEGS IS NOT IN THE SUMS, in
     either half of the ratio: its income is the sliver Khipu could see and its
     investing is whatever was bought with money that arrived somewhere unseen, so
     leaving one in puts a rate on the window that the month itself refuses. The
     gap is still summed over every month, because that is the notice.

     ONLY A MONTH WITH INCOME. `ownTransfersWithheld` judges a gap against the
     income that remains and expects the no-income rule to have spoken first; asked
     about a month with none, any own-name leg at all exceeds half of nothing. So a
     month with no salary and a small transfer to the owner's other account was
     dropped whole, its rent and groceries with it, while the same month without the
     transfer was summed. A month with no income gives the window no rate of its own
     to refuse, so it is summed like any other. */
  /* A MONTH NO SPENDING SOURCE REACHES IS LEFT OUT FIRST, and is not an own-name gap
     either: its income is whatever a broker paid into it, and there is no spending
     beside it to put a share on. It stays in `ids` and in the own-transfers notice. */
  const covered = months.filter((m) => !m.uncovered);
  const counted = covered.filter((m) => !(m.income > 0 && ownTransfersWithheld(m.ownTransfers, m.income)));
  const gapped = months.filter((m) => m.ownTransfers);
  const ownTransfers = gapped.length
    ? {
      in: gapped.reduce((n, m) => n + m.ownTransfers!.in, 0),
      out: gapped.reduce((n, m) => n + m.ownTransfers!.out, 0),
      currency: gapped[0]!.ownTransfers!.currency,
      ...(gapped.some((m) => m.ownTransfers!.unconverted)
        ? { unconverted: gapped.reduce((n, m) => n + (m.ownTransfers!.unconverted ?? 0), 0) } : {}),
    }
    : undefined;
  return {
    months: counted.length,
    ids: months.map((m) => m.month),
    income: counted.reduce((n, m) => n + m.income, 0),
    fixed: counted.reduce((n, m) => n + m.fixed, 0),
    variable: counted.reduce((n, m) => n + m.variable, 0),
    invest: counted.reduce((n, m) => n + m.invest, 0),
    investedMonths: counted.filter((m) => m.invest > 0).length,
    ...(netSales > 0 ? { netSales } : {}),
    ...(ownTransfers ? { ownTransfers } : {}),
    ...(counted.length < covered.length ? { ownGapMonths: covered.length - counted.length } : {}),
    ...(covered.length < months.length ? { uncoveredMonths: months.length - covered.length } : {}),
  };
}

/** How many closed months the year totals reach back. */
export const YEAR_MONTHS = 12;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const bucketsOf = (p: Period) => {
  const t = { fixed: 0, invest: 0, variable: 0 };
  for (const l of p.lines) t[l.bucket] += l.amount;
  return t;
};
/** The first day of the month after `id` (`YYYY-MM`), as `YYYY-MM-DD`. */
const nextMonthStart = (id: string) => {
  const [y, m] = id.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
};

export function monthCloseCutoff(today: string, sources: SourceSync[]) {
  /* The cut-off: nothing at or after this day is complete. Today, or the last
     sync of the stalest source if that is earlier. A month is closed when the
     day after it ends is no later than the cut-off. */
  let cutoff = today;
  let heldBackBy: Baseline["heldBackBy"];
  for (const s of sources) {
    if (s.lastSyncedAt === null) continue;
    const day = isoDay(s.lastSyncedAt);
    if (day < cutoff) { cutoff = day; heldBackBy = { name: s.name, since: day }; }
  }
  return { cutoff, heldBackBy };
}

export function baseline(
  periods: Period[],
  { today, sources, prefs }: { today: string; sources: SourceSync[]; prefs?: Partial<Preferences> },
): Baseline {
  const { cutoff, heldBackBy: slowest } = monthCloseCutoff(today, sources);
  let heldBackBy = slowest;
  /* Named only if it actually costs a month: a source synced this morning and
     a source synced yesterday both leave last month closed. */
  const lastMonth = periods
    .filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id) && nextMonthStart(p.id) <= today)
    .map((p) => p.id).sort().at(-1);
  if (heldBackBy && lastMonth && nextMonthStart(lastMonth) <= cutoff) heldBackBy = undefined;

  const allClosed = periods
    .filter((p) => !p.derived && /^\d{4}-\d{2}$/.test(p.id) && nextMonthStart(p.id) <= cutoff)
    .sort((a, b) => b.id.localeCompare(a.id));
  /* A MONTH WITH NO INCOME HAS NO SAVINGS RATE, and so it is not one of the months
     a TYPICAL month is made of. Its income of nothing would drag the median income
     down and put an invented rate on the home screen, so the typical month is the
     last three closed months that HAD income. Only when none did is a month with
     none used, and the rate is then withheld for saying so (`savingsWithheld`).
     A month whose income is mostly money moved to accounts Khipu does not hold
     (`ownTransfersWithheld`) is left out on the same terms: its rate is withheld.
     So is a month that invested more than came in (`INVESTED_MORE_THAN_INCOME`,
     ADR-0028): a median of rates over a month paid from savings is not a rate.
     `closedThrough` and the year are still over every closed month: what is closed
     is a fact about the sync, not about the pay. */
  const earning = allClosed.filter(
    (p) => !p.noSpendingData && p.netIncome > 0 && !ownTransfersWithheld(p.ownTransfers, p.netIncome)
      && !investedAboveIncome(bucketsOf(p).invest, p.netIncome),
  );
  /* THE FALLBACK IS COVERED MONTHS TOO. With no month earning, the typical month used
     every closed month, including one no spending source reaches whose only content
     was a broker's dividend: rent in the one covered month and nothing in the other
     read as half the rent. With no covered month there is no typical month, and the
     year below still says how many were left out. */
  const closed = (earning.length ? earning : allClosed.filter((p) => !p.noSpendingData)).slice(0, BASELINE_MONTHS);

  if (!allClosed.length) return { months: [], heldBackBy };

  /* A TYPICAL MONTH, BUILT AS ONE, so `cashflowMetrics` stays the only
     definition of a surplus, a floor and a rate. Each of income and the three
     buckets is the MEDIAN of the closed months, and the surplus and the rate
     then follow from those — never a median of three surpluses beside a median
     of three incomes that need not belong together.

     MEDIAN, NOT MEAN, and the mean shipped first. Found in testing: one closed
     month carried a bonus-and-equity payout four times a salary, and the mean
     put a monthly surplus several times the real one on the home screen, beside
     a savings rate made to look low by the same swollen income. AGENTS.md says
     it for forecasting already — a mean absorbs the one month that is not like
     the others. With two months the median is their mean; with one, itself. */
  const typical = (months: Period[]) => {
    const totals = months.map(bucketsOf);
    return cashflowMetrics({
      ...months[0]!,
      id: "baseline",
      netIncome: median(months.map((p) => p.netIncome)),
      /* THE TYPICAL MONTH'S OWN GAP IS THE MEDIAN OF THE MONTHS', like everything
         else in it, and never the first month's carried over by the spread above —
         that month's gap against another month's median income would judge nothing.
         It is what withholds the rate when even the months chosen were gappy. */
      ownTransfers: months.some((p) => p.ownTransfers)
        ? {
          in: median(months.map((p) => p.ownTransfers?.in ?? 0)),
          out: median(months.map((p) => p.ownTransfers?.out ?? 0)),
          currency: months.find((p) => p.ownTransfers)!.ownTransfers!.currency,
        }
        : undefined,
      lines: (["fixed", "invest", "variable"] as const).map((bucket) => ({
        category: bucket, bucket, amount: median(totals.map((t) => t[bucket])),
      })),
    }, prefs);
  };
  /* Summed by `totalsOfMonths`, which the overview's timeframe uses too, so a
     window covering the score's months cannot add them up differently. */
  const year: YearTotals = totalsOfMonths(allClosed.slice(0, YEAR_MONTHS)
    .map((p) => ({
      month: p.id, income: p.netIncome, ...bucketsOf(p), netSales: p.netSales, ownTransfers: p.ownTransfers,
      uncovered: p.noSpendingData,
    })));
  return {
    year,
    months: closed.map((p) => p.id), ...(closed.length ? { metrics: typical(closed) } : {}), heldBackBy,
    closedThrough: allClosed[0]!.id,
  };
}

export type DataGap = { name: string; since: string; failing: boolean };

/**
 * The API sources a reader should know have stopped feeding the figures.
 *
 * A failing connection, whenever it last worked; or a working one a week
 * without a sync. Never-synced sources are a setup step, not a gap — the
 * getting-started card already asks for those.
 */
export function dataGaps(sources: SourceSync[], now: number): DataGap[] {
  return sources
    .filter((s) => s.lastSyncedAt !== null)
    .filter((s) => s.failing || now - s.lastSyncedAt! * 1000 > STALE_DAYS * 86_400_000)
    .map((s) => ({ name: s.name, since: isoDay(s.lastSyncedAt!), failing: s.failing }));
}
