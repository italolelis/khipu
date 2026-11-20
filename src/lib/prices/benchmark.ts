import type { GlobalScope, Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   Choosing what to measure against.

   A benchmark is only fair if it is a thing the investor could actually have
   bought instead. Comparing a euro-denominated global portfolio against the
   S&P 500 in dollars mixes in a currency bet and flatters or punishes the
   comparison for reasons that have nothing to do with the choices made.

   So the candidates here are all euro-quoted UCITS ETFs on Xetra, ordered by
   how well each matches a diversified global equity portfolio. Whichever is
   already priced in the database wins, which usually means the investor's own
   core holding — the best benchmark of all, since it is literally the passive
   alternative to the rest of the portfolio.
--------------------------------------------------------------------------- */

export type Benchmark = { symbol: string; label: string };

/**
 * How many stored closes a benchmark needs before it is worth plotting.
 *
 * Roughly five months of trading days. Below that the comparison line is too
 * short to say anything about a portfolio's growth, and it does not read as
 * missing data — it reads as a benchmark that went flat, which is a wrong
 * answer rather than an absent one.
 *
 * NAMED BECAUSE IT WAS WRITTEN THREE TIMES. It was a bare `> 100` in both
 * functions below, and a third copy in the test asserting the boundary — so a
 * threshold that rose would leave the test passing while the picker offered
 * benchmarks that no longer qualified. A test that restates the number it is
 * checking cannot catch it changing.
 */
export const MIN_CLOSES_TO_PLOT = 101;

const CANDIDATES: Benchmark[] = [
  { symbol: "VWCE.DE", label: "FTSE All-World" },
  { symbol: "EUNL.DE", label: "MSCI World" },
  { symbol: "IWDA.AS", label: "MSCI World" },
  { symbol: "VUSA.DE", label: "S&P 500" },
];

/**
 * The key the reader's own choice of benchmark is stored under.
 *
 * EXPORTED, SINCE khipu-private#148, so `src/app/prices/actions.ts` — the one caller that
 * writes this key — spells it once rather than repeating the string. Two
 * spellings of one setting key is how a write and a read come to silently
 * stop agreeing.
 */
export const OVERRIDE_KEY = "portfolio.benchmark";

/**
 * The best benchmark we already hold prices for, if any.
 *
 * THE READER'S OWN CHOICE IS SCOPED AND THE PRICE HISTORY IS NOT, which is the
 * one thing khipu-private#146 made visible in this function. The override comes off
 * `scope.store.settings` — one row per user, keyed on `(user_id, key)`, because
 * a global unique on `key` would mean the second reader to pick a benchmark
 * overwrote the first's and then read it. The close counts come off
 * `scope.shared.prices`, which has no identity to scope by and must not: the
 * history is shared so nobody pays to fetch the same series twice.
 *
 * A MALFORMED STORED VALUE FALLS THROUGH TO THE DEFAULTS RATHER THAN THROWING,
 * and that is why the port hands back a raw string. `src/domain/settings.ts`
 * argues it: parsing behind the adapter would mean a value somebody edited by
 * hand fails inside storage, where the only available answer is to throw, and
 * a bad benchmark preference would take the portfolio page down.
 */
export async function defaultBenchmark(scope: Scope): Promise<Benchmark | undefined> {
  const override = await scope.store.settings.get(OVERRIDE_KEY);
  if (override) {
    try {
      const b = JSON.parse(override) as Benchmark;
      if (b.symbol) return b;
    } catch { /* fall through to the defaults */ }
  }

  for (const c of CANDIDATES) {
    if (await scope.shared.prices.closes(c.symbol) >= MIN_CLOSES_TO_PLOT) return c;
  }
  return undefined;
}

/**
 * Every benchmark the UI can offer — those with enough history to plot.
 *
 * `closes()` IS A COUNT AND THEREFORE AN `::int` ON POSTGRES, and this is the
 * function where a missing cast would have been hardest to see. `count(*)` is
 * `bigint` there and `pg` returns a `bigint` as a STRING — and `"101" >= 101`
 * is TRUE by JavaScript's coercion while `"99" >= 101` is false, so the
 * comparison below would keep working right up until a string comparison went
 * the other way. `src/domain/market.ts` § closes carries the argument for why
 * the cast is in the query rather than in a `Number()` here.
 */
export async function availableBenchmarks(g: GlobalScope): Promise<Benchmark[]> {
  const offered: Benchmark[] = [];
  for (const c of CANDIDATES) {
    if (await g.shared.prices.closes(c.symbol) >= MIN_CLOSES_TO_PLOT) offered.push(c);
  }
  return offered;
}
