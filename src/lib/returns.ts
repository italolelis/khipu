/* ---------------------------------------------------------------------------
   The value series, and everything derivable from it with no I/O.

   SPLIT OUT OF `performance.ts` FOR A REASON THAT IS NOT TIDINESS. That file
   reaches for the database, so any client component importing a VALUE from it
   drags `better-sqlite3` into the browser bundle and the build dies on a bare
   `Can't resolve 'fs'` with a stack trace pointing at nothing useful. AGENTS.md
   records the same failure for `preferences.ts`; the monthly returns table hit
   it the moment it imported a threshold constant rather than only types.

   So the shape of the series and the arithmetic over it live here — no
   database, no clock, no React — and `performance.ts` is the part that goes to
   disk. `portfolio.ts` is client-importable for the same reason; this is that
   line drawn through one more module.
--------------------------------------------------------------------------- */

export type ValuePoint = {
  date: string;
  /** Market value of the securities held on this date. */
  value: number;
  /** Cumulative money paid in, net of withdrawals, at cost. */
  invested: number;
  /** TWR growth index, 100 at the start. */
  index: number;
  /**
   * Held securities that had no usable price on this day.
   *
   * The valuation loop below skips a holding it cannot price — no series, no
   * close on or before the date, or no FX rate — and carries on. That is the
   * right behaviour for a curve (the alternative is a hole) and it makes the
   * curve quietly narrower than the portfolio it is labelled with. On this
   * database that is not hypothetical: 30 of 120 traded instruments have prices
   * that begin AFTER their first trade, one of them by five and a half years.
   *
   * ABSENT WHEN THE DAY WAS WHOLE, rather than `0`. It is on the wire for two
   * thousand days, so the common case should cost nothing, and an absent field
   * reads as "nothing to report" at every level above.
   */
  unpriced?: number;
  /**
   * Securities held on this day, priced or not — the denominator `unpriced`
   * needs to mean anything. "16 unpriced" is alarming against 18 held and
   * unremarkable against 120, and the reader cannot tell which from the
   * numerator. Carried only on the days that have an `unpriced` to divide.
   */
  held?: number;
};

/** One calendar month of the growth index. */
export type MonthReturn = {
  /** Time-weighted return for the month, as a percentage. */
  pct: number;
  /** The most holdings left unpriced on any single day of the month... */
  unpriced?: number;
  /** ...and how many were held that day, so the gap can be read as a share. */
  held?: number;
};

/** One calendar year of them. */
export type YearReturns = {
  year: number;
  /**
   * Twelve slots, January at index 0.
   *
   * `undefined` IS NOT ZERO and the type is the only thing keeping them apart.
   * Before the first holding, and after the last finished month, there is no
   * measurement — which is a different fact from a month that was measured and
   * did not move.
   */
  months: Array<MonthReturn | undefined>;
  /** The months present, compounded. Never annualised — see `incomplete`. */
  total: number;
  /** Fewer than twelve months in this row, so `total` is not a year's figure. */
  incomplete: boolean;
  /** Growth since inception at the end of the last month present, as a pct. */
  cumulative: number;
  /** The worst month's coverage gap, so a row cannot look whole when a cell is not. */
  unpriced?: number;
  held?: number;
};

/* ---------------------------------------------------------------------------
   THE INDEX, MONTH BY MONTH.

   Pure: value points in, year rows out. No database, no clock, no `Date.now()`
   — "today" is the last point, because the caller already built the series up
   to today and a second opinion about what day it is could only disagree with
   the first. That is what makes this testable against a literal array, which
   matters more here than almost anywhere else in the app: the tile above the
   chart shows this index once, and this table is about to show it eighty times.

   THREE KINDS OF NOTHING, AND ONLY ONE OF THEM IS A NUMBER.

     before inception   the portfolio did not exist. No measurement.
     not finished yet   twelve days of April is not April.
     measured, flat     0%. A number, and the only one of the three.

   Collapse any two of those into a dash and the reader learns the portfolio was
   flat through months it did not exist for.

   WHY THE FIRST MONTH IS KEPT AND THE LAST IS NOT, though both are stubs. The
   days missing from the first month are days with no portfolio, so the return
   over the days that existed IS that month's whole return. The days missing
   from the current month are days that have not happened, and they will carry
   returns. One stub is complete and the other is a forecast.

   A PARTIAL YEAR IS COMPOUNDED, NEVER ANNUALISED. The competitor screen that
   prompted this prints -100.00% for a year with seven months missing; that is
   what extrapolating from a stub buys you. Three months of gains are three
   months of gains, and the row says how many it had.
--------------------------------------------------------------------------- */

/**
 * When a coverage gap is worth a mark on the screen, as a share of holdings.
 *
 * SOME GAP IS THE NORMAL CASE HERE, which is the whole reason a threshold
 * exists rather than a mark on anything above zero. Measured on the real
 * database: 69 of 77 months have at least one unpriced holding, and most of
 * those are two or three out of forty — five per cent, and a mark on 90% of the
 * cells is wallpaper that teaches nothing. The gaps that matter are not evenly
 * spread: 2021 and 2022 run at 20–25% while 2024 onward runs at 5–8%, so a
 * tenth separates the years reconstructed from most of the portfolio from the
 * years reconstructed from three quarters of it.
 *
 * The exact count is on every affected cell regardless, in its title — the
 * threshold decides what is SHOWN, never what is recorded. And it is stated on
 * screen, because a rule the reader cannot see is one they cannot check.
 *
 * A COUNT OF HOLDINGS, NOT A SHARE OF VALUE, and that is a real limitation
 * rather than a simplification: an unpriced holding has no value to weigh it
 * by. Sixteen tiny positions and sixteen large ones read the same here.
 */
export const COVERAGE_WARN = 10;

const DAY = 86_400_000;

/** The last calendar day of `YYYY-MM`. Day zero of the next month is it. */
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

function endOfMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return iso(Date.UTC(y!, m!, 0));
}

export function monthlyReturns(points: ValuePoint[]): YearReturns[] {
  if (points.length < 2) return [];

  // The index is rebased to 100 at inception, but read it rather than assume
  // it: the base belongs to the series, and a literal here would silently
  // disagree with it the day the series is built from a different start.
  const base = points[0]!.index;
  if (!(base > 0)) return [];

  /* Last point of each month, and the month's worst coverage. The worst rather
     than the last: a month with one badly-covered day still produced a figure
     that is not the whole portfolio's, and reporting the final day's coverage
     would hide exactly the months that need the flag. */
  const byMonth = new Map<string, { index: number; unpriced: number; held: number }>();
  for (const p of points) {
    const ym = p.date.slice(0, 7);
    const seen = byMonth.get(ym);
    const worse = (p.unpriced ?? 0) > (seen?.unpriced ?? 0);
    byMonth.set(ym, {
      index: p.index,                                     // points are ordered
      unpriced: worse ? p.unpriced! : seen?.unpriced ?? 0,
      // The denominator travels with the numerator it belongs to: the worst
      // day's held count, not some other day's.
      held: worse ? p.held ?? 0 : seen?.held ?? 0,
    });
  }

  // The series stops at today, so its last month is only finished if the series
  // reached that month's final day.
  const last = points.at(-1)!.date;
  const months = [...byMonth.entries()]
    .filter(([ym]) => last >= endOfMonth(ym))
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (!months.length) return [];

  const rows = new Map<number, YearReturns>();
  let prev = base;
  for (const [ym, m] of months) {
    const year = Number(ym.slice(0, 4));
    let row = rows.get(year);
    if (!row) {
      row = {
        year, months: Array<MonthReturn | undefined>(12).fill(undefined),
        total: 0, incomplete: true, cumulative: 0,
      };
      rows.set(year, row);
    }
    row.months[Number(ym.slice(5, 7)) - 1] = {
      pct: (m.index / prev - 1) * 100,
      ...(m.unpriced > 0 ? { unpriced: m.unpriced, held: m.held } : {}),
    };
    // Recomputed as the row grows rather than accumulated, so the two figures
    // cannot drift apart: the year is the product of its own cells, and the
    // cumulative is the index at the last month the row actually has.
    const present = row.months.filter((x): x is MonthReturn => x !== undefined);
    row.total = (present.reduce((f, x) => f * (1 + x.pct / 100), 1) - 1) * 100;
    row.incomplete = present.length < 12;
    row.cumulative = (m.index / base - 1) * 100;
    const worst = present.reduce<MonthReturn | undefined>(
      (w, x) => ((x.unpriced ?? 0) > (w?.unpriced ?? 0) ? x : w), undefined);
    if (worst?.unpriced) { row.unpriced = worst.unpriced; row.held = worst.held; }
    prev = m.index;
  }

  return [...rows.values()].sort((a, b) => b.year - a.year);
}

/* ---------------------------------------------------------------------------
   RISK, SIDE BY SIDE — and the one rule that makes it worth printing.

   The chart has drawn a benchmark beside the portfolio for months, and the risk
   tiles below it have reported volatility and drawdown against nothing at all.
   A reader can watch the two lines diverge and still not say whether they took
   more risk to get there, which is the only question the pair of numbers exists
   to answer.

   THE COMPARISON IS THE WHOLE DANGER. "You are twice as volatile as the index"
   is a sentence someone will rebalance on, and it is worthless if the first
   figure covers a crash the second one starts after. That failure has no shape:
   no NaN, no dash, no empty tile — two plausible percentages, one of them
   measuring a different decade. So both figures here are computed over ONE day
   set, built from the days both series actually cover, and the window is
   reported beside them so it can be checked rather than trusted.

   WHICH DAYS COUNT:

     in both series        the intersection by date.
     benchmark carried     DROPPED, and this is the rule the first version of
                           this function got wrong. `buildBenchmark` emits a
                           point for every portfolio date with the last close
                           carried forward, so intersecting by DATE alone matches
                           everything and the guard does nothing. A carried day
                           has a return of exactly zero — not because the index
                           held still, but because nobody looked. Counting those
                           as observations pulled the benchmark's volatility
                           below its real figure, on a screen built to make that
                           number trustworthy. Absent is not zero; it is the same
                           rule the blank month above obeys.
     neither one moved     dropped. Genuinely measured, genuinely unchanged, and
                           a shared non-event in both standard deviations.

   A day the portfolio moved and the benchmark did not trade is dropped too, and
   nothing is lost by it: the index is cumulative, so that move is carried into
   the return of the next day the benchmark did trade. The alternative is to
   keep the day and record a zero for a market that was shut, which is the
   fabrication this whole function exists to avoid.

   WHAT REMAINS IS OBSERVATIONS — days on which at least one of the two was
   measured and moved — and the annualisation counts them rather than assuming
   how many a year holds. That used to be a √252 that was honest here only
   because what remained happened to be trading days; it stopped being safe to
   assume the moment a series that trades at weekends could be in the curve.

   BEST AND WORST DAY ARE NOT EXTENDED TO THE BENCHMARK, deliberately. Nobody
   holds an index, so its single worst day did not happen to anyone. Volatility
   and drawdown describe a period one could have lived through; a worst day is
   an anecdote about a security nobody owns.
--------------------------------------------------------------------------- */

/**
 * The shortest overlap worth a figure, in trading days.
 *
 * Sixty, about three months. A standard deviation over a handful of days is
 * noise wearing a percentage sign, and it would be printed in a tile beside a
 * figure drawn from seven years with nothing to say which is which. The spec's
 * rule: "when the overlap is too short to be meaningful, no comparison is shown
 * rather than a thin one."
 */
export const MIN_OVERLAP = 60;

/** Volatility and drawdown for one series, over one agreed set of days. */
export type RiskFigures = {
  /** Annualised standard deviation of daily returns, as a percentage. */
  volatility: number;
  /** Deepest peak-to-trough fall within the window, as a negative percentage. */
  maxDrawdown: number;
};

export type RiskComparison = {
  /**
   * Daily observations behind both figures — days the benchmark traded and the
   * portfolio has a point for. Printed, so the scope is never implied.
   */
  days: number;
  /** The baseline both drawdowns are measured from. */
  from: string;
  /** The last day counted. */
  to: string;
  /** Carried here so a caller cannot pair these figures with another label. */
  label: string;
  portfolio: RiskFigures;
  benchmark: RiskFigures;
};

/**
 * Trading days in a year — the annualisation this function no longer assumes.
 *
 * Kept because it is still the right answer when a series is too short to have
 * a density worth reading, and because naming it is the only way the fallback
 * below can say what it is falling back to.
 */
export const TRADING_DAYS = 252;

/**
 * The shortest span, in days, whose observation density is worth believing.
 *
 * A month. Ten moves inside a week is not evidence that the market trades five
 * hundred times a year, and a series whose observations all land on one date
 * spans nothing at all. Below this the assumed trading year stands, which is
 * both a defensible answer and exactly what such a series reported before.
 */
export const MIN_ANNUALISATION_SPAN = 30;

/**
 * Days in a year, leap years averaged in — the same 365.25 `performance.ts`
 * uses to turn a span into years for the annualised TWR. It is the denominator
 * that turns "1,500 observations over 2,100 days" into "261 a year", so it sits
 * beside the constant it is measured against rather than inline.
 */
const CALENDAR_DAYS_PER_YEAR = 365.25;

/** A daily return, and the day it belongs to. */
export type DatedReturn = { date: string; r: number };

/**
 * How many observations a year, judged by what the series actually holds.
 *
 * THE CONSTANT WAS RIGHT BY COINCIDENCE, AND NOT QUITE RIGHT. √252 held only
 * because of two facts a long way from the arithmetic: a security does not move
 * at a weekend, and both callers drop a day on which nothing moved. So a
 * calendar year of securities arrived here as roughly a trading year of
 * observations, and the constant matched what was there closely enough that
 * nobody looked.
 *
 * A BROAD MULTI-EXCHANGE PORTFOLIO CAN SIT NEAR 260 A YEAR, NOT 252, because
 * almost no weekday is quiet: many instruments across several exchanges with FX
 * underneath means a holiday on one of them is a trading day for the portfolio,
 * so the ~9 days a year that make 261 weekdays into 252 trading days never
 * arrive. The old figure was therefore about 2% low before any coin existed.
 *
 * A COIN MOVES ON A SUNDAY, which is the failure that forced this: the same
 * year then arrives as roughly 365 observations, still scaled as if it were
 * 252, and the reported figure comes out about a sixth too low with nothing on
 * screen to say so.
 *
 * INCLUSIVE OF BOTH ENDS, so a run of consecutive days comes out at exactly
 * 365.25 rather than a fraction above it, and so a single-date series spans one
 * day rather than zero.
 */
function observationsPerYear(obs: DatedReturn[]): number {
  let first = obs[0]!.date, last = obs[0]!.date;
  for (const o of obs) {                      // ISO dates sort as strings, and
    if (o.date < first) first = o.date;       // neither caller's ordering is
    if (o.date > last) last = o.date;         // this function's to rely on.
  }
  const spanDays = (Date.parse(last) - Date.parse(first)) / DAY + 1;
  if (!(spanDays >= MIN_ANNUALISATION_SPAN)) return TRADING_DAYS;
  return (obs.length * CALENDAR_DAYS_PER_YEAR) / spanDays;
}

/**
 * Annualised standard deviation, as a percentage. Sample, not population.
 *
 * EXPORTED, AND `computePerformance` USES THIS ONE. It was written here as a
 * second copy of the six lines already in `performance.ts` and the two had
 * already drifted apart in what they were fed — which is how a tile comes to
 * print two different figures for "your volatility" in the same row. The
 * ARITHMETIC is shared; the day-set rule stays with each caller, because that
 * is the part that genuinely differs and the part worth reading.
 *
 * TAKES DATES, NOT BARE RETURNS, and that is the whole of the crypto change:
 * the annualisation needs to know what period the observations span, and a
 * `number[]` cannot say. The signature is the enforcement — a caller with only
 * returns to hand cannot reach a wrong answer, it fails to compile.
 *
 * One consequence worth knowing: the figure is now invariant to whether a
 * non-event was dropped on the way in. A zero adds nothing to the sum of
 * squares and nothing to the period spanned, so it raises the count and lowers
 * the deviation in the same proportion. Under √252 that filtering was
 * load-bearing; now it decides the reported day count and nothing else.
 */
export function annualisedVol(obs: DatedReturn[]): number {
  if (obs.length < 2) return 0;
  const mean = obs.reduce((a, b) => a + b.r, 0) / obs.length;
  const variance = obs.reduce((a, b) => a + (b.r - mean) ** 2, 0) / (obs.length - 1);
  return Math.sqrt(variance) * Math.sqrt(observationsPerYear(obs)) * 100;
}

/**
 * Deepest fall from a running peak, as a negative percentage.
 *
 * `performance.ts` keeps its own loop because it also reports the dates the
 * fall ran between; this one answers the number alone. Same reason as above —
 * one of them was going to change and the other was not.
 */
export function drawdown(index: number[]): number {
  let peak = index[0] ?? 0, worst = 0;
  for (const v of index) {
    if (v > peak) peak = v;
    if (peak > 0) worst = Math.min(worst, (v / peak - 1) * 100);
  }
  return worst;
}

export function compareRisk(
  portfolio: Array<{ date: string; index: number }>,
  benchmark: Array<{ date: string; index: number; carried?: boolean }>,
  label: string,
): RiskComparison | undefined {
  if (portfolio.length < 2 || benchmark.length < 2) return undefined;

  // Days the index actually traded. A carried close is not an observation.
  const byDate = new Map(benchmark.filter((b) => !b.carried).map((b) => [b.date, b.index]));
  // Driven off the portfolio so the result is in date order without a sort, and
  // so a benchmark carrying dates the portfolio does not have cannot widen it.
  const both = portfolio
    .filter((p) => byDate.has(p.date))
    .map((p) => ({ date: p.date, p: p.index, b: byDate.get(p.date)! }));
  if (both.length < 2) return undefined;

  const pReturns: DatedReturn[] = [], bReturns: DatedReturn[] = [];
  /* Seeded with the first shared day. It contributes no RETURN — there is
     nothing before it to measure against — but it is the peak both drawdowns
     start from, which is the whole point of rebasing to the overlap. */
  const pIndex = [both[0]!.p], bIndex = [both[0]!.b];
  const from = both[0]!.date;
  let to = both[0]!.date;

  for (let i = 1; i < both.length; i++) {
    const prev = both[i - 1]!, cur = both[i]!;
    if (!(prev.p > 0) || !(prev.b > 0)) continue;
    const rp = cur.p / prev.p - 1;
    const rb = cur.b / prev.b - 1;
    // Neither moved: a day both were shut. See the header — dropped from BOTH
    // or from neither, never from one.
    if (rp === 0 && rb === 0) continue;
    pReturns.push({ date: cur.date, r: rp }); bReturns.push({ date: cur.date, r: rb });
    pIndex.push(cur.p); bIndex.push(cur.b);
    to = cur.date;
  }

  if (pReturns.length < MIN_OVERLAP) return undefined;

  return {
    days: pReturns.length,
    from, to, label,
    portfolio: { volatility: annualisedVol(pReturns), maxDrawdown: drawdown(pIndex) },
    benchmark: { volatility: annualisedVol(bReturns), maxDrawdown: drawdown(bIndex) },
  };
}
