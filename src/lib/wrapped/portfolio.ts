/* ---------------------------------------------------------------------------
   THE PORTFOLIO CARD'S FACTS (#156, docs/research/wrapped-proposal.md § 5).

   NO NEW DEFINITION, ONLY A WINDOW. The return is `analysePerformance`'s
   time-weighted return, the months are its `byMonth`, the dividends are
   `analyseDividends`' payer-days. What this file adds is the window and the
   refusals.

   THE WALK OPENS THE DAY BEFORE 1 JANUARY. The index is rebased to 100 on the
   first day of the walk and that day's own move is never counted, so a walk
   opened on 1 January would leave New Year's Day out of the year. Opened on
   31 December, the first counted move is 1 January's, and January's monthly
   return runs from the last close of December like every other month's.

   IT ENDS AT THE WRAPPED CUTOFF, NOT TODAY (`to`). A reader may wrap on
   3 January, and the year's return must not carry what the market did over the
   holidays.

   TIME-WEIGHTED, NEVER VALUE. Paying in is not a gain, so the card's figure is
   the index, not the balance. December is never ranked: it is a partial month
   (the cutoff's), and `monthlyReturns` drops an unfinished month anyway.

   THE CARD IS SKIPPED, NEVER ESTIMATED (user story 53). A return is withheld
   when:
     - nothing was held in the window (no trades, or all sold before it);
     - a trade's money could not be converted (`tradesWithheld`): the index is
       broken on that day;
     - on any day of the window a held investment had no price: that day's value
       is part of the portfolio, and a return over it describes only part;
     - an account of the year holds positions no trade rebuilds: they are absent
       from the curve, and a figure called "your portfolio" would silently be a
       subset.
   The last is stricter than the Portfolio page, which shows the return under a
   warning. A story card has no room for that warning, and § 2 asks the story to
   say only what it can stand behind.

   EACH REFUSAL IS JUDGED ON THE WINDOW, NOT ON TODAY. A reader wraps in January;
   a dividend with no rate paid on 28 December, or a broker whose positions moved
   in on 2 January, is not the year's and once withheld it all the same, because
   both checks read the whole history as it stands today. Dividends now count only
   the unconverted payments dated in the window. Holdings are a snapshot of today
   and have no past, so the one dated fact about an uncovered account is when its
   rows begin: an account whose first row is after the cutoff was not part of the
   year and is let go. One with no rows at all cannot be dated and still withholds.
   The uncovered accounts come from the performance walk already made
   (`Performance.uncoveredAccounts`), so the trades are not loaded a second time.

   DIVIDENDS BY DAY, NOT BY MONTH. `analyseDividends().months` buckets by
   calendar month, and the window ends on the 22nd; summing December's bucket
   would count payments after the cutoff. Its payers' `days` are dated, so the
   window is cut exactly. The count is payment days with a positive net, the same
   count the Dividends page gives a payer; the total is signed, so a reversal
   cancels what it reverses.
--------------------------------------------------------------------------- */
import type { Scope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";
import { analyseDividends } from "@/lib/dividends";

/** One month's time-weighted return, as a percentage. */
export type MonthMove = { month: string; pct: number };

export type DividendFacts =
  | { kind: "known"; count: number; total: number }
  | { kind: "withheld"; reason: string };

export type PortfolioFacts =
  | { kind: "withheld"; reason: string }
  | {
    kind: "known";
    /** Time-weighted return from 1 January to the Wrapped cutoff, as a percentage. */
    twr: number;
    /** Each whole month of the window in which something was held, in order, with its time-weighted return. */
    months: MonthMove[];
    /** The best and worst of `months`. Null with fewer than two: one month is not a best and a worst. */
    bestMonth: MonthMove | null;
    worstMonth: MonthMove | null;
    dividends: DividendFacts;
  };

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * The portfolio card's facts over `window`, and the inputs they rest on (for the
 * snapshot's inputs hash). `wholeMonths` are the months that may be ranked.
 */
export async function portfolioFacts(
  scope: Scope, window: { from: string; through: string }, wholeMonths: string[],
): Promise<{ facts: PortfolioFacts; inputs: unknown }> {
  const span = `between ${longDate(window.from)} and ${longDate(window.through)}`;
  const withheld = (reason: string) => ({ facts: { kind: "withheld" as const, reason }, inputs: { withheld: reason } });

  const perf = await analysePerformance(scope, { from: dayBefore(window.from), to: window.through });
  const points = (perf?.points ?? []).filter((p) => p.date >= window.from);
  const held = points.filter((p) => p.value > 0 || p.unpriced !== undefined);
  if (!perf || !held.length) return withheld(`no investments were held ${span}, so there is no return to report`);

  if (perf.tradesWithheld) return withheld(`the year's return is not reported: ${perf.tradesWithheld}`);

  const gaps = points.filter((p) => p.unpriced !== undefined);
  if (gaps.length) {
    const most = Math.max(...gaps.map((p) => p.unpriced!));
    return withheld(
      `on ${gaps.length} day${gaps.length === 1 ? "" : "s"} ${span} up to ${most} of your investments had no price, `
      + "so a return would describe only part of the portfolio",
    );
  }

  const candidates = perf.uncoveredAccounts ?? [];
  const began = new Map((candidates.length ? await scope.store.reports.firstTransactions(candidates.map((a) => a.id)) : [])
    .map((f) => [f.accountId, f.date]));
  const uncovered = [...new Set(candidates
    .filter((a) => !began.has(a.id) || began.get(a.id)! <= window.through)
    .map((a) => a.name))];
  if (uncovered.length) {
    return withheld(
      `${uncovered.join(", ")} ${uncovered.length === 1 ? "holds" : "hold"} positions the trade history cannot rebuild, `
      + "so a return would leave them out",
    );
  }

  /* RANKED: whole months of the year in which something was held. A month before
     the first purchase, or after everything was sold, reads 0% and is not a month
     the portfolio had. */
  const heldMonths = new Set(points.filter((p) => p.value > 0).map((p) => p.date.slice(0, 7)));
  const months: MonthMove[] = [];
  for (const row of perf.byMonth) {
    row.months.forEach((m, i) => {
      const month = `${row.year}-${String(i + 1).padStart(2, "0")}`;
      if (m && wholeMonths.includes(month) && heldMonths.has(month)) months.push({ month, pct: m.pct });
    });
  }
  const ranked = [...months].sort((a, b) => b.pct - a.pct || a.month.localeCompare(b.month));
  const enough = ranked.length >= 2;

  const div = await analyseDividends(scope);
  const days = div.payers.flatMap((p) => p.days).filter((d) => d.date >= window.from && d.date <= window.through);
  const missing = (div.unconvertedOn ?? []).filter((d) => d >= window.from && d <= window.through).length;
  const dividends: DividendFacts = missing
    ? {
      kind: "withheld",
      reason: `${missing} dividend payment${missing === 1 ? " has" : "s have"} no exchange rate on `
        + `${missing === 1 ? "its" : "their"} day, so the year's total would be short by an amount Khipu cannot know`,
    }
    : {
      kind: "known",
      count: days.filter((d) => d.amount > 0).length,
      total: Math.round(days.reduce((s, d) => s + d.amount, 0) * 100) / 100 || 0,
    };

  const facts: PortfolioFacts = {
    kind: "known",
    twr: perf.twr,
    months,
    bestMonth: enough ? ranked[0]! : null,
    worstMonth: enough ? ranked.at(-1)! : null,
    dividends,
  };
  /* THE INPUTS: the curve's end and the months and payment days it was read from. */
  return {
    facts,
    inputs: { end: points.at(-1), points: points.length, months, days: days.map((d) => [d.date, d.amount]) },
  };
}
