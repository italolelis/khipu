import type { GlobalScope, Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   Which currencies exist, which ones this app can actually convert, and how.

   THREE FACTS THAT ARE OFTEN CONFLATED, and every bug in this area comes from
   treating them as one:

     1. WHICH CURRENCIES EXIST is ISO 4217, and it is not this project's job to
        keep a copy. `Intl.supportedValuesOf("currency")` is the standard list,
        already in the runtime, already localised by `Intl.DisplayNames`. A
        hardcoded array of "the ones we thought of" is a list that is wrong the
        day someone opens an account in a currency nobody anticipated.

     2. WHICH ONES CAN BE CONVERTED is whatever the FX provider publishes — the
        ECB reference set, about thirty. A currency we cannot price is one we
        must not silently add to a total.

     3. WHAT THE TOTALS ARE IN is the user's base currency, which is a
        preference, not a constant.

   Offering only (2) would be wrong: someone with a Brazilian account needs to
   record it in BRL whether or not a rate exists. So all of (1) is offered and
   (2) is marked, and an amount we cannot convert is reported as unconvertible
   rather than added in as though the rate were 1.

   THE 1:1 ASSUMPTION IS THE BUG THIS EXISTS TO KILL. Account balances were
   summed into net worth without conversion, so a dollar counted as a euro —
   roughly a 12% overstatement on those accounts, with nothing on screen to
   suggest anything was wrong.
--------------------------------------------------------------------------- */

/** Every ISO 4217 code the runtime knows, which is the standard's own list. */
export const ISO_CURRENCIES: readonly string[] = Intl.supportedValuesOf("currency");

const NAMES = new Intl.DisplayNames(["en"], { type: "currency" });

/** "US Dollar". Falls back to the code, which is never wrong, only terse. */
export const currencyName = (code: string) => {
  try { return NAMES.of(code) ?? code; } catch { return code; }
};

/** Is this a currency at all? ISO's own answer, not a copy of it. */
export const isKnownCurrency = (code: string) =>
  /^[A-Za-z]{3}$/.test(code) && ISO_CURRENCIES.includes(code.toUpperCase());

export type CurrencyOption = {
  code: string;
  name: string;
  /** A rate exists, so amounts in it can join a total. */
  convertible: boolean;
  /** Already used by an account, so it belongs at the top of a picker. */
  inUse: boolean;
};

/**
 * The pivot every rate is quoted against.
 *
 * Frankfurter publishes units-of-X per 1 EUR, so EUR is the hub of the graph
 * rather than a preference. The user's base currency is a separate thing and
 * may be anything — `convert` goes through this to get there.
 */
export const PIVOT = "EUR";

/**
 * Codes that are not ISO 4217 but stand for something that is.
 *
 * TWO KINDS, AND ONLY ONE OF THEM IS FREE. GBp and GBX are London quoting
 * pence — the same currency under another name, and normalising is exact.
 *
 * USDT AND USDC ARE A SIMPLIFICATION, STATED HERE RATHER THAN ASSUMED. Most
 * coins have no euro pair and no dollar pair either; the deep books are the
 * stablecoins, so a crypto quote arrives denominated in one and there is no
 * ECB rate for a thing the ECB does not publish. Treating them as USD is what
 * lets such a holding be CONVERTED — the alternative is not a safer number,
 * it is no number, because `convert` returns null and the position drops out
 * of the total it belongs in.
 *
 * What it costs: a depeg is invisible here. A stablecoin at 0.97 would price
 * the holding 3% high and nothing on screen would say so. That has never yet
 * been large enough to matter against the FX move it replaces, and it is the
 * reason the price series stores what the exchange actually said — the pair's
 * own currency travels with the quote, and this alias applies only at the
 * moment of conversion.
 */
const ALIAS: Record<string, string> = {
  GBp: "GBP", GBX: "GBP",
  USDT: "USD", USDC: "USD",
};
export const normaliseCurrency = (c: string) => ALIAS[c] ?? c;

/* ---------------------------------------------------------------------------
   THE RATES ARE HANDED IN, AND THAT IS WHAT THIS TYPE IS FOR.

   `rateOn` used to reach for a connection and read one row per conversion. It
   was the only thing in this file that reached, and it was excused at length,
   because `convert` reads as arithmetic — four scalars in, a number out — and
   is called from genuinely pure code: `sumLoansInBase` folds a list it was
   handed, the subscription forecaster walks dates. Threading a connection down
   to them would have turned a dozen pure functions into connection-carrying
   ones to serve a lookup they had no idea was happening.

   WHICH WAS THE REAL DEFECT, NOT THE EXEMPTION. A function that looks like
   arithmetic and quietly reads the database is what makes an async sweep
   expensive: the moment that read is awaited, every one of the twenty callers
   becomes async too, and the sweep spreads out of the data layer into
   arithmetic that has no business being asynchronous. A `convert` that is
   handed its rates stays synchronous and pure for ever, and the sweep stops at
   the boundary where the I/O actually is.

   SO WHOEVER IS ALREADY DOING I/O LOADS THEM. Every caller that converts was
   already reading the database for the thing it was converting — a property, a
   balance, a subscription, a trade — so this costs them one more query each and
   costs the arithmetic nothing.

   AND IT IS NOT FREE, WHICH IS MEASURED RATHER THAN GLOSSED OVER. The table is
   small and small by construction — `trackedCurrencies` only ever fetches
   quotes that appear in somebody's data, so it is on the order of ten thousand
   rows across a handful of currencies. Over a table of that shape one load is
   3.3ms, median of twenty, against 0.9µs for the retired per-conversion lookup.
   So a screen doing a dozen conversions pays about 3ms it did not pay before,
   and the portfolio pass — two thousand days across a hundred instruments,
   which `cache.ts` names as the expensive loop in this app — saves most of a
   tenth of a second.

   PURITY IS THE REASON, NOT SPEED, and it is worth being plain about that: the
   3ms buys a `convert` that cannot be made asynchronous by a change three
   layers away. If it ever does matter it is one memoisation in one function
   rather than twenty call sites, which is the same trade `cache.ts` made.

   THE WHOLE TABLE, NOT THE CURRENCIES A CALLER HAPPENS TO NEED. Asking for a
   subset would mean every caller declaring its currencies up front, which is a
   second place for the alias rule to be forgotten — and forgetting it is how a
   coin quoted in USDT gets flagged unconvertible for ever.
--------------------------------------------------------------------------- */

/** One quote currency's published rates, ascending by date. */
type FxSeries = { readonly dates: readonly string[]; readonly rates: readonly number[] };

/**
 * Units of each quote currency per 1 EUR, by date.
 *
 * Deliberately not a list of rows: every conversion asks "the latest rate on or
 * before this date", and the portfolio analysis asks it tens of thousands of
 * times across two thousand days. A per-quote series with a binary search over
 * it is the shape `performance.ts` already uses for closes, for the same reason.
 */
export type FxRates = ReadonlyMap<string, FxSeries>;

/**
 * A rate table from rows in any order.
 *
 * THE ONE PLACE THE ORDERING IS ESTABLISHED, so a table built by hand in a test
 * cannot be subtly different from one that came out of the database — `rateOn`
 * binary-searches, and an unsorted series answers confidently and wrongly.
 *
 * TWO COMPARATORS, AND THEY AGREE ONLY BECAUSE THE DATES ARE ISO-8601. This
 * sorts with `localeCompare`, matching how dates are compared elsewhere in this
 * codebase; `rateOn` searches with `<=`, which is UTF-16 code-unit order. For
 * fixed-width `YYYY-MM-DD` — ASCII digits and hyphens, lexicographic order
 * equal to chronological — the two orders are identical. They would stop being
 * identical for any date spelling that is not fixed-width ASCII, and the search
 * would then land on the wrong row rather than fail, so a change of date format
 * has to change both or neither.
 *
 * A ZERO OR NON-FINITE ROW IS KEPT RATHER THAN FILTERED, and that is not
 * laziness. `rateOn` refuses such a rate for the row it LANDED on; dropping it
 * here would fall back to an older rate instead, which is a different answer —
 * a plausible figure where there used to be an honest refusal.
 */
export function fxRatesFrom(
  rows: Iterable<{ quote: string; date: string; rate: number }>,
): FxRates {
  const byQuote = new Map<string, Array<{ date: string; rate: number }>>();
  for (const r of rows) {
    const at = byQuote.get(r.quote) ?? [];
    at.push({ date: r.date, rate: r.rate });
    byQuote.set(r.quote, at);
  }
  return new Map([...byQuote].map(([quote, at]) => {
    at.sort((a, b) => a.date.localeCompare(b.date));
    return [quote, { dates: at.map((r) => r.date), rates: at.map((r) => r.rate) }];
  }));
}

/**
 * Every published rate, in one read. For callers that are already doing I/O.
 *
 * Takes a `GlobalScope` rather than reaching for one: an FX rate belongs to
 * nobody, so there is no identity to check, but which database is still a
 * question — see `scope.ts`.
 *
 * NOT ORDERED IN SQL, on purpose. `fxRatesFrom` owns the ordering invariant for
 * every table however it was built, and an `ORDER BY` here would make the read
 * look like the thing that guarantees it.
 */
export async function loadFxRates(g: GlobalScope): Promise<FxRates> {
  return fxRatesFrom(await g.shared.fx.rates());
}

/** Index of the last date on or before `date`, -1 for none. */
function lastOnOrBefore(series: FxSeries, date: string): number {
  // The same search `closeAsOf` runs over a price series. Linear would be ~2,000
  // steps per conversion here, and the performance pass converts on every day of
  // every holding.
  let lo = 0, hi = series.dates.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series.dates[mid]! <= date) { hit = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return hit;
}

/** The date of the rate `rateOn` would use; null when there is none. */
export function rateDateOn(rates: FxRates, quote: string, date: string): string | null {
  const series = rates.get(normaliseCurrency(quote));
  return series?.dates[series ? lastOnOrBefore(series, date) : -1] ?? null;
}

/**
 * Units of `quote` per 1 EUR, on or before `date`. A pure lookup.
 *
 * WALKING BACKWARDS IS NOT A CONVENIENCE. FX publishes on business days and
 * markets close on different ones, so an exact-date lookup misses on every
 * weekend and holiday — often enough to leave holes in a value series, which
 * read on a chart as the portfolio having briefly lost a position.
 *
 * A ZERO OR NON-FINITE STORED RATE IS NO RATE. Dividing by it yields Infinity
 * or NaN, and either one reaching the screen is a bug there is a test against.
 */
export function rateOn(rates: FxRates, quote: string, date: string): number | null {
  const c = normaliseCurrency(quote);
  if (c === PIVOT) return 1;
  const series = rates.get(c);
  if (!series) return null;

  const hit = lastOnOrBefore(series, date);
  if (hit < 0) return null;

  const rate = series.rates[hit]!;
  return rate && Number.isFinite(rate) ? rate : null;
}

/* ---------------------------------------------------------------------------
   THE SAME CONVERSION, RENDERED AS SQL.

   WHY IT HAS TO EXIST. The rollup that feeds Cashflow, Budget and the run rate
   aggregates in SQLite — one GROUP BY over twelve thousand allocations — and it
   summed raw amounts, so R$10,000 of Brazilian investing arrived in a euro
   Sankey as €10,000. Five times too big, on the biggest chart in the app, with
   nothing on screen to suggest anything was wrong. That is exactly the 1:1
   assumption this module opens by saying it exists to kill, and `performance.ts`
   had already killed it for trades with `toBase`; the rollup never adopted it.

   WHY NOT JUST CALL `convert` PER ROW. It would mean pulling every allocation
   into JS and rebuilding the bucketing rules — the category and bucket CASEs —
   outside the query that owns them. Two implementations of what counts as
   "Fixed" is a worse duplication than two implementations of a rate lookup.

   SO THERE ARE TWO RENDERINGS OF ONE RULE, AND THEY ARE HELD TOGETHER BY A TEST.
   `fx-sql.test.ts` runs both over every currency and date in the database and
   asserts they agree to the cent. The alias table and the pivot below are shared
   source rather than retyped, so the only thing that can drift is the arithmetic
   — which is what the test pins.

   NULL RATHER THAN THE INPUT, exactly as `convert` does. SUM ignores NULLs, so a
   currency with no rate silently leaves the total; every caller of this therefore
   also has to count what it could not convert. `unconvertibleSql` is that count,
   and it is not optional.
--------------------------------------------------------------------------- */

/** The alias table as a SQL CASE, generated so the two renderings cannot drift. */
const aliasSql = (currency: string) => Object.entries(ALIAS)
  .reduce((sql, [from, to]) => `${sql} WHEN '${from}' THEN '${to}'`, `CASE ${currency}`)
  + ` ELSE ${currency} END`;

/**
 * A base currency safe to inline into SQL, or a throw.
 *
 * INLINED RATHER THAN BOUND, because the expression names it up to three times
 * and better-sqlite3 will not mix named parameters with the positional ones every
 * caller already uses. It comes off a profile the reader can type into, so it is
 * checked against ISO rather than trusted — a currency code is three letters and
 * anything else is a bug or an attack, and neither should reach a query.
 */
function literalCurrency(code: string): string {
  const c = normaliseCurrency(code.toUpperCase());
  if (!isKnownCurrency(c)) throw new Error(`not a currency code: ${code}`);
  return c;
}

/** Units of `quote` per 1 EUR on or before `date`, as SQL. Null when none. */
const rateSql = (quote: string, date: string) =>
  `(CASE WHEN ${quote} = '${PIVOT}' THEN 1.0 ELSE (
      SELECT fx.rate FROM fx_rates fx
       WHERE fx.quote = ${quote} AND fx.date <= ${date}
       ORDER BY fx.date DESC LIMIT 1
    ) END)`;

/**
 * `amount`, in `base`, at the rate on the row's OWN date. A SQL expression.
 *
 * EVERY ARGUMENT IS A COLUMN EXPRESSION except `base`, which is a literal — see
 * `literalCurrency`. The date is the row's, never today's: converting six years
 * of history at one rate smears currency movement into what reads as a change in
 * spending, which is the note this whole module is built around.
 */
export function toBaseSql(
  { amount, currency, date, base }:
  { amount: string; currency: string; date: string; base: string },
): string {
  const to = literalCurrency(base);
  const from = aliasSql(currency);
  /* THE COMMON ROW COSTS NOTHING, AND THAT IS MEASURED RATHER THAN ASSUMED, as
     `allocations.ts` says in capitals to do. Twelve thousand four hundred of
     twelve thousand seven hundred allocations are already in the base currency,
     and this short-circuit keeps every one of them off the rate table. The
     rollup's spending query on a copy of the real database: 60.56 ms raw against
     61.45 ms converted, over twenty runs. Without the short-circuit every row
     pays for a correlated lookup to be told its rate is 1. */
  return `(CASE WHEN ${from} = '${to}' THEN ${amount} ELSE `
    + `${amount} / ${rateSql(from, date)}`
    + (to === PIVOT ? "" : ` * ${rateSql(`'${to}'`, date)}`)
    + " END)";
}

/** 1 where the row could NOT be converted, so a caller can count what it lost. */
export function unconvertibleSql(args:
  { amount: string; currency: string; date: string; base: string }): string {
  return `(CASE WHEN ${args.amount} IS NOT NULL AND ${toBaseSql(args)} IS NULL THEN 1 ELSE 0 END)`;
}

/**
 * Convert between any two currencies on a given date, via EUR.
 *
 * Returns null rather than the input when no rate is available. That
 * distinction is the whole point: a caller that receives null must decide
 * whether to exclude the amount or flag it, and a caller that receives the
 * unconverted number back has no way to know anything was wrong. Every silent
 * currency bug in this codebase came from a function that returned its input.
 *
 * The DATE MATTERS and is not optional. Converting five years of history at
 * today's rate smears currency moves into what looks like investment
 * performance, which is the note the FX module was written around.
 *
 * `rates` IS A PARAMETER AND NOT A LOOKUP, which is what makes this the
 * arithmetic it reads as: same arguments, same answer, no connection anywhere
 * near it. See the block above `FxRates` for what it used to do instead and
 * what that would have cost the async sweep.
 */
export function convert(
  amount: number, from: string, to: string, date: string, rates: FxRates,
): number | null {
  const f = normaliseCurrency(from);
  const t = normaliseCurrency(to);
  if (f === t) return amount;

  const fromRate = rateOn(rates, f, date);
  const toRate = rateOn(rates, t, date);
  if (fromRate == null || toRate == null) return null;

  // amount / fromRate is EUR; × toRate lands in the target. EUR is the pivot,
  // so there is never a chain of cross-rates to get the wrong way round.
  return (amount / fromRate) * toRate;
}

/**
 * Currencies with at least one stored rate — the ones a total can include.
 *
 * THE PIVOT IS ADDED HERE RATHER THAN STORED. `fx_rates` holds units-of-X per
 * one euro, so a EUR row would be the constant 1 recorded a few thousand times;
 * `src/domain/global.ts` § quotes() states that the port's answer excludes it
 * and that the caller adds it. This is the caller.
 */
export async function convertibleCurrencies(g: GlobalScope): Promise<Set<string>> {
  return new Set([PIVOT, ...await g.shared.fx.quotes()]);
}

/**
 * Every currency, ordered so a picker is usable: the ones already in use
 * first, then the convertible ones, then the rest of ISO 4217.
 *
 * `inUse` comes from the accounts table rather than a config list, because the
 * set of currencies that matter to someone is a fact about their accounts.
 */
export async function currencyOptions(scope: Scope): Promise<CurrencyOption[]> {
  /* TWO INDEPENDENT READS, SO THEY GO TOGETHER. One is a shared table and one
     is this scope's accounts; neither needs the other's answer, and on Postgres
     a sequential pair is two round trips to build one picker. */
  const [convertible, inUse] = await Promise.all([
    convertibleCurrencies(scope),
    scope.store.reports.accountCurrencies(),
  ]);
  const used = new Set(inUse);

  // ISO plus anything already stored — a currency in the data that ISO has
  // since retired must still be selectable, or editing that account silently
  // changes its currency to whatever the picker defaults to.
  const codes = [...new Set([...ISO_CURRENCIES, ...used])];

  return codes
    .map((code) => ({
      code,
      name: currencyName(code),
      convertible: convertible.has(normaliseCurrency(code)),
      inUse: used.has(code),
    }))
    .sort((a, b) =>
      Number(b.inUse) - Number(a.inUse) ||
      Number(b.convertible) - Number(a.convertible) ||
      a.code.localeCompare(b.code));
}
