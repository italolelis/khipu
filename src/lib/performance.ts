import { memo } from "@/lib/cache";
import type { Scope } from "@/lib/scope";
import { securityKeyFor, toBase } from "@/lib/prices/sync";
import { loadFxRates, type FxRates } from "@/lib/money/currency";
import { isinChanges } from "@/lib/isin-change";
import { buildLots, type LotLedger, type LotRefusal, type LotTrade } from "@/lib/lots";
import { isReward, rewardBasis } from "@/lib/rewards";
import { brokerSplitLegs, splitCalendar } from "@/lib/splits";
import {
  annualisedVol, compareRisk, monthlyReturns,
  type DatedReturn, type RiskComparison, type ValuePoint, type YearReturns,
} from "@/lib/returns";

/* ---------------------------------------------------------------------------
   Portfolio performance.

   This is the part that separates a holdings list from a portfolio tracker, and
   it rests on one idea worth stating plainly:

     YOU CANNOT COMPUTE A RETURN FROM TODAY'S POSITIONS.

   Valuing the shares you hold now against historical prices produces a curve
   that looks exactly like a performance chart and is not one — it is a backtest
   of the current portfolio, and it flatters every position you added to after a
   fall. The real curve needs the SHARE COUNT ON EACH DAY, which comes from the
   trade history and nowhere else.

   Two return numbers, because they answer different questions and disagree:

     TWR  time-weighted. Strips out the timing and size of your contributions,
          so it measures the INVESTMENTS. This is the number to compare against
          an index, and the one a fund would quote.
     MWR  money-weighted (XIRR). Includes the timing, so it measures YOUR
          experience. Paying in steadily before a rise beats paying in before a
          fall, and this is the number that notices.

   Drawdown is measured on the TWR index, never on portfolio value. A portfolio
   receiving monthly contributions can fall 30% and still show a rising balance;
   a drawdown taken from the value curve would report no loss at all.
--------------------------------------------------------------------------- */

/* The value series and everything derivable from it live in `lib/returns.ts`,
   which touches no database — re-exported here so callers keep one import and
   the split stays an implementation detail. WHY IT IS SPLIT AT ALL: this file
   reaches for `better-sqlite3`, so a client component importing any VALUE from
   it drags the driver into the browser bundle and the build dies on a bare
   "Can't resolve 'fs'". `lib/portfolio.ts` is client-importable for exactly
   this reason and this file never can be. */
export type { ValuePoint, MonthReturn, YearReturns, RiskComparison, RiskFigures } from "@/lib/returns";

export type Performance = {
  points: ValuePoint[];
  /** Total time-weighted return over the window, as a percentage. */
  twr: number;
  /** Annualised TWR. Undefined for windows under a year — misleading there. */
  twrAnnualised?: number;
  /**
   * The money-weighted return, or why there is none. Never both, never neither.
   *
   * A UNION RATHER THAN TWO OPTIONAL FIELDS, and the difference is a string that
   * lied. As `mwr?: number` beside `mwrWithheld?: string` the caller had to write
   * a fallback for the case where both were missing — `?? "not available"` — which
   * cannot happen and would have been exactly the uninformative sentence this
   * whole change exists to delete. Held as one field, that branch does not exist
   * to be written, and "exactly one of the two" stops being a property a test has
   * to check and becomes one the type holds.
   */
  mwr: MoneyWeighted;
  /** Deepest peak-to-trough fall of the TWR index, as a negative percentage. */
  maxDrawdown: number;
  maxDrawdownFrom?: string;
  maxDrawdownTo?: string;
  /** Annualised standard deviation of daily returns, as a percentage. */
  volatility: number;
  /** Best and worst single days, as percentages. */
  bestDay?: { date: string; pct: number };
  worstDay?: { date: string; pct: number };
  currentValue: number;
  totalInvested: number;
  /** Value minus net invested. Includes dividends received. */
  absoluteGain: number;
  dividendsReceived: number;
  /**
   * Why the RETURN figures are withheld: some trade could not be converted to the
   * base currency, or the history rebuilds a day it cannot value (`curveWithheld`);
   * absent when neither happened. It qualifies `twr`, `mwr`, `absoluteGain` and the
   * risk figures together, and the consumers that draw or quote the index.
   *
   * A REASON, NOT A NUMBER. For the unconvertible-trade case the refused trade's
   * MONEY is left out of the walk (counting it raw mixes two currencies into one
   * total, counting it as zero understates what was paid in), so none of those
   * describes the portfolio. The curve's VALUES and `currentValue` stand — they rest
   * on quantities — but the index is broken, so `byMonth`, `risk`, `benchmark` and
   * the best and worst day are emptied here, and a caller withholds `maxDrawdown`
   * and `volatility` with this reason.
   *
   * IT IS NOT THE REASON FOR EVERY FIGURE ON THE PAGE. What was paid in
   * (`totalInvested`) is withheld by `moneyWithheld` alone, and today's value by
   * `valueWithheld` alone: a quantity gap breaks the daily walk, not the sum of the
   * converted trade money and not a last day that holds only real positions.
   */
  tradesWithheld?: string;
  /**
   * Why `totalInvested` is withheld: a trade's money could not be converted, so what
   * was paid in is wrong by an unknown amount. The money half of `tradesWithheld`,
   * and the only half that touches a sum of trade money. Absent otherwise.
   */
  moneyWithheld?: string;
  /**
   * Why the value curve itself is not to be drawn: on some day a rebuilt position
   * was NEGATIVE (more sold than the trades ever bought) or the whole portfolio
   * valued at or below zero. Names the instruments. It is also folded into
   * `tradesWithheld`, because the return index is broken by the same days.
   * "The value curve stands" is true of an unconvertible trade and false of this.
   * It does NOT say `currentValue` is wrong: see `valueWithheld`.
   */
  curveWithheld?: string;
  /**
   * Why `currentValue` is not to be quoted: on the LAST day a priced position was
   * negative, or the portfolio valued at or below zero. A gap in the past, or a
   * sell-only instrument with no price (which is in no value), leaves the last day
   * sound and this absent. Implies `curveWithheld`.
   */
  valueWithheld?: string;
  /**
   * The accounts holding positions no trade rebuilds (`uncoveredHoldingAccounts`), by id
   * and name: the ones `warnings` names. Read from TODAY's holdings, the only ones stored,
   * so a caller with a window of its own decides which of them it covers (Wrapped).
   */
  uncoveredAccounts?: Array<{ id: string; name: string }>;
  /** Coverage caveats the UI must show rather than bury. */
  warnings: string[];
  benchmark?: BenchmarkSeries;
  /**
   * The same index, month by month, newest year first.
   *
   * FOLDED IN HERE RATHER THAN FETCHED SEPARATELY. It is derived from `points`
   * and nothing else, so a second entry point would mean a second memo key over
   * the same two-thousand-day walk — the most expensive computation in the app,
   * paid twice to answer one question two ways.
   */
  byMonth: YearReturns[];
  /**
   * The portfolio's volatility and drawdown against the benchmark's, both
   * measured over the days the two series share.
   *
   * ABSENT WHEN THERE IS NOTHING HONEST TO SAY — no benchmark resolved, or too
   * little overlap to make a standard deviation mean anything. The tiles then
   * say so, which is a different screen from one that quietly shows the
   * portfolio's figure alone and lets it read as a verdict.
   */
  risk?: RiskComparison;
};

export type BenchmarkSeries = {
  symbol: string;
  label: string;
  /** Index rebased to 100 on the same start date as the portfolio. */
  points: BenchmarkPoint[];
  totalReturn: number;
};

/**
 * One day of the benchmark, and whether the index actually traded that day.
 *
 * `carried` MATTERS MORE THAN IT LOOKS. The series below has a point for every
 * portfolio date, with the last close carried forward over weekends, holidays
 * and any day the exchange was shut — which is right for a chart, because the
 * alternative is a hole in a line. It is wrong for arithmetic: a carried day
 * has a return of exactly zero, and a zero return is an observation. Feed those
 * to a standard deviation and the index comes out calmer than it ever was.
 *
 * Absent on the days it did trade, so the common case costs nothing on the wire.
 */
export type BenchmarkPoint = { date: string; index: number; carried?: true };

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * How an instrument is named in a sentence meant for a person.
 *
 * A COIN IS NAMED BY ITS SYMBOL, NOT BY THE SECURITY'S NAME: a coin that was only
 * ever traded is filed under its counterparty (found in testing: coins all
 * called after the exchange), so the name says nothing about which coin it is. The
 * synthetic keys are never shown raw.
 */
function instrumentLabel(id: string, name: string | undefined): string {
  if (id.startsWith("coin:")) return `${id.slice("coin:".length)} (coin)`;
  return name?.trim() || id;
}

/** At most five names, then a count, so one sentence stays one sentence. */
function nameList(labels: string[], max = 5): string {
  const unique = [...new Set(labels)];
  return unique.length <= max
    ? unique.join(", ")
    : `${unique.slice(0, max).join(", ")} and ${unique.length - max} more`;
}

/**
 * A rebuilt quantity below minus this is a short position; above it is rounding.
 *
 * A broker rounds a fractional sale to its own decimals, and a coin is quoted to
 * eight, so a position sold in full can rebuild to a residue of a few units in
 * the eighth place. A millionth of a unit is worth a fraction of a cent at any
 * price here and is not a position anybody holds short.
 */
const SHORT_QUANTITY = 1e-6;

export type Trade = {
  date: string; securityId: string; accountId: string; quantity: number; amount: number;
  /** `quantity` before splits restated it. */
  booked?: number;
  /** The trade's own currency, which is not always the reporting one. */
  currency: string;
  /** A Reward's value on arrival, in `currency`; see `lib/rewards.ts`. */
  basis?: number;
  /**
   * The row is a Reward, whether or not it carries a value: a Reward with no
   * price has no `basis`, and without this it is indistinguishable from a unit
   * that arrived in kind.
   */
  reward?: true;
  /** What the source said the movement was; null when it did not. */
  movement?: "trade" | "transfer" | null;
  /** What the row says it is: the evidence an ISIN change is paired on. */
  description?: string;
};

/**
 * Signed trades, oldest first, with quantities restated in TODAY's shares.
 *
 * A fill records the share count as it stood that day. After a 10-for-1 split
 * those shares are ten of today's, so summing raw quantities reports a position
 * a tenth of its real size — verified against Nvidia, whose June 2024 split
 * made the reconstruction read 14.9 shares against an actual 40.4.
 */
export async function loadTrades(scope: Scope): Promise<Trade[]> {
  /* ONTO THE PORT: `Reporting.securityTrades()` for the transactions
     themselves, and no join to `securities` — that table carries no `user_id`
     and belongs on the shared store. `src/domain/reporting.ts` § SecurityTrade
     argues why the symbol is resolved here instead, against
     `Securities.list()`, which is the same shared read `src/lib/prices/sync.ts`
     already uses to answer the identical question. */
  const rows = await scope.store.reports.securityTrades();
  /* `t.id` IS NOT DECORATION AND IS NOT TEST-COVERED, which is worth saying in
     the same breath. `ORDER BY t.date` alone is not a total order, and this
     database holds 265 instrument-days carrying more than one fill — so which
     same-day trade came first was SQLite's business, and `buildLots` breaks
     FIFO ties by the order it is given. `./sql/security-trades.sql` carries
     the explicit `ORDER BY t.date, t.id` forward as a guarantee rather than an
     accident of SQLite's rowid order, which is what the query this replaced
     relied on without saying so. */

  const { factorFor, ratiosOn } = await splitCalendar(scope);

  /* A SPLIT THE BROKER BOOKED AS A SELL AND A BUY is the feed's to apply, not the
     ledger's (ADR-0018). Stored before the adapter learned to drop the pair, it
     read as a disposal and then as a purchase on top of the restated count —
     a phantom realised gain and a position about double the broker's. Left out
     here, for the value curve, the lots and the reconciliation alike, and only
     when the feed has that split on that day. Nothing is deleted. */
  const splitLegs = brokerSplitLegs(rows, ratiosOn);

  return rows.filter((r) => !splitLegs.has(r)).map((r) => {
    // Only splits AFTER the trade restate it; ones before are already reflected.
    const factor = factorFor(r.securityId, r.date);
    return {
      date: r.date, securityId: r.securityId, accountId: r.accountId,
      quantity: r.quantity * factor, booked: r.quantity, amount: r.amount, currency: r.currency,
      /* FROM THE RAW QUANTITY, NOT THE RESTATED ONE: the basis is money, and a
         split no more changes what a reward was worth than what a buy cost. */
      basis: rewardBasis(r),
      ...(isReward(r.description) ? { reward: true as const } : {}),
      movement: r.movement,
      description: r.description,
    };
  });
}

/**
 * Every instrument's lots, rebuilt from the trade history.
 *
 * FROM `loadTrades`, WHICH IS THE POINT OF PUTTING THIS HERE rather than
 * anywhere closer to the pure function. Those quantities are restated for
 * splits, and lots are exactly where an unrestated one would do its damage: a
 * 10-for-1 turns a lot of 1.5 shares into 15 without changing what was paid, so
 * building from raw quantities would price the lot ten times too high and hand
 * a disposal a tenth of the units it should consume. The unit cost falls out of
 * the adjusted quantity, so the money is right whichever side of a split a
 * trade sits on.
 *
 * PER SECURITY, because a lot belongs to an instrument and not to a portfolio.
 * Deliberately NOT per account, unlike `reconcilePositions` next door: that
 * compares against a broker's own position, which is a per-account fact, while
 * a disposal consumes what is held — and the crypto import already puts a
 * holding and its trades on different accounts on purpose.
 *
 * AND THE MONEY IS CONVERTED HERE, at each trade's own date, for the same
 * reason.
 *
 * (THIS IS THE LOTS PATH ONLY. The value curve and its return figures are
 * `computePerformance`, which summed raw trade amounts until khipu-private#162 and now
 * converts them itself, at the same dates and by the same `toBase` — a
 * convertible ledger here said nothing about the curve.)
 *
 * `buildLots` is pure arithmetic over signed numbers and cannot know
 * what currency they are in; this database holds one dollar-denominated
 * purchase against two and a half thousand euro ones, and its cost basis went
 * into a euro ledger as a dollar figure until this existed. That is the 1:1
 * assumption `money/currency.ts` was written to kill, and it is invisible on
 * screen: the lot looks ordinary and every gain that consumes it is wrong by
 * whatever the dollar did since.
 *
 * EACH TRADE AT ITS OWN DATE, NEVER ONE RATE FOR THE SET. A cost basis is what
 * left the account on the day it left, and proceeds are what arrived on the day
 * they arrived. Converting a decade of trades at today's rate would smear
 * currency movement into what reads as trading skill — the note the FX module is
 * built around — so the date is the trade's and there is no default.
 */
export function lotsFor(scope: Scope): Promise<Map<string, LotLedger>> {
  /* THE PROMISE IS MEMOISED, NOT THE LEDGER, which is the same way round
     `allPeriods` in `src/db/rollup.ts` does it and for the reason recorded
     there: caching the resolved value would need an await inside `memo` and
     would let two callers race past its `has` check before either had stored
     anything. */
  return memo(`lots:${scope.userId}`, async () => {
    const bySecurity = new Map<string, LotTrade[]>();
    /* ONE READ FOR EVERY TRADE, INSIDE THE MEMO. A decade of trades converted at
       their own dates used to be two prepared lookups each; the rates are the
       same table every time and the ledger is built once per request. */
    const rates = (await loadFxRates(scope));
    /* REFUSED RATHER THAN GUESSED, and collected per security so it lands in the
       ledger the trade belonged to. `toBase` returns null when no rate is
       published for a currency — the deliberate design of `convert`, so a caller
       has to decide — and the decision here is that a trade this app cannot
       price in the base currency is a gap in the data. Dropping it silently
       would leave a lot missing from a ledger that still looked complete; adding
       it unconverted would mix two currencies into one total. */
    const unpriced = new Map<string, LotRefusal[]>();
    const all = await loadTrades(scope);
    /* A PAIRED ISIN CHANGE IS ONE POSITION (`lib/isin-change.ts`): the out-leg
       hands its lots to the in-leg, which is what keeps the successor from being
       "an acquisition with no cost" and the old line from being "transferred out,
       not sold" for shares that were never gone. Keyed by the two trades
       THEMSELVES: found again by account, day and instrument, a sale of the old
       instrument on the day of the change matched too, was handed over with the
       lots and vanished from Realised. */
    const outOf = new Map<Trade, string>();
    const inOf = new Map<Trade, { change: string; from: string; ratio: number }>();
    isinChanges(all).forEach((c, i) => {
      outOf.set(c.out, `${i}`);
      // The old identifier's shares in the new one's, when a split has restated only one of them.
      inOf.set(c.in, { change: `${i}`, from: c.from, ratio: c.in.quantity / -c.out.quantity });
    });
    const carriesFrom = new Map<LotTrade, { change: string; from: string; ratio: number }>();
    for (const t of all) {
      const amount = toBase(t.amount, t.currency, t.date, rates);
      if (amount === null) {
        unpriced.set(t.securityId, [...(unpriced.get(t.securityId) ?? []), {
          date: t.date,
          /* ABSOLUTE, BECAUSE A REFUSAL'S QUANTITY IS ALWAYS POSITIVE. `t.quantity`
             is the feed's own signed figure — negative on a sale — and passing it
             through put "−4" on a screen under the word "unmatched", which was
             wrong twice over: wrong sign, and nothing was being matched. */
          quantity: Math.abs(t.quantity),
          kind: "unpriced",
          reason: `no rate for ${t.currency} on ${t.date}, so this trade is not in the ledger`,
        }]);
        continue;
      }
      /* A reward's basis is money in the trade's currency, converted at its own
         date like the cost of a purchase. No rate leaves it undefined, and
         `buildLots` then refuses the lot as uncosted rather than costing it at
         a figure in the wrong currency. */
      const basis = t.basis === undefined
        ? undefined : toBase(t.basis, t.currency, t.date, rates) ?? undefined;
      const at = bySecurity.get(t.securityId) ?? [];
      const leg: LotTrade = { date: t.date, quantity: t.quantity, amount, basis, movement: t.movement };
      const out = outOf.get(t), into = inOf.get(t);
      if (out) { leg.continues = true; leg.change = out; }
      if (into) carriesFrom.set(leg, into);
      at.push(leg);
      bySecurity.set(t.securityId, at);
    }
    /* A security whose ONLY trades were unconvertible still needs a ledger, or
       the refusal has nowhere to be reported and the instrument reads as one
       that was never traded. */
    for (const id of unpriced.keys()) if (!bySecurity.has(id)) bySecurity.set(id, []);
    /* THE OLD INSTRUMENT'S LEDGER FIRST, since the new one takes its lots. Memoised,
       and a chain that loops back on itself reads as no carry rather than recursing. */
    const built = new Map<string, LotLedger>();
    const building = new Set<string>();
    const ledgerOf = (id: string): LotLedger => {
      const done = built.get(id);
      if (done) return done;
      const trades = bySecurity.get(id) ?? [];
      if (!building.has(id)) {
        building.add(id);
        for (const leg of trades) {
          const carried = carriesFrom.get(leg);
          if (carried && bySecurity.has(carried.from)) {
            leg.carry = ledgerOf(carried.from).continued
              ?.filter((c) => c.change === carried.change).flatMap((c) => c.consumed)
              .map((c) => ({ ...c, quantity: c.quantity * carried.ratio, unitCost: c.unitCost / carried.ratio }));
          }
        }
        building.delete(id);
      }
      const ledger = buildLots(trades);
      const refused = unpriced.get(id);
      const out = refused ? { ...ledger, refusals: [...ledger.refusals, ...refused] } : ledger;
      built.set(id, out);
      return out;
    };
    return new Map([...bySecurity.keys()].map((id) => [id, ledgerOf(id)]));
  });
}

/**
 * Does the reconstructed position match what the broker says we hold?
 *
 * The single most important check in this file. Everything downstream — the
 * value curve, TWR, drawdown — is built on cumulative trade quantities, and a
 * silent mismatch produces a chart that is entirely plausible and entirely
 * wrong. Two real causes found this way: sell quantities double-negated into
 * purchases, and an unhandled stock split.
 *
 * IT PROVES NOTHING FOR A SOURCE WHOSE HOLDINGS ARE DERIVED. Those holdings are
 * rebuilt from the same trades with the same split factors (`lib/splits.ts`),
 * so both sides agree whatever the trades say. It checks a Source that reports
 * its own positions (ADR-0018).
 */
export type Reconciliation = {
  name: string; isin: string; accountId: string;
  reconstructed: number; actual: number; deltaPct: number;
};

export function reconcilePositions(scope: Scope): Promise<Reconciliation[]> {
  return memo(`reconcile:${scope.userId}`, () => computeReconciliation(scope));
}

async function computeReconciliation(scope: Scope): Promise<Reconciliation[]> {
  // PER ACCOUNT, not per instrument. The same ETF held at two brokers has two
  // holding rows and two independent trade streams; comparing one broker's
  // trades against the other's position produces a spectacular false alarm
  // (2,754% off, in testing) and hides any real one.
  const trades = await loadTrades(scope);
  const summed = new Map<string, number>();
  for (const t of trades) {
    const k = `${t.accountId}\u0000${t.securityId}`;
    summed.set(k, (summed.get(k) ?? 0) + t.quantity);
  }

  /* ONTO THE PORT: `HoldingStore.list()` rather than a second SQL query the
     port never had — the filter and the ISIN uppercasing move to TypeScript,
     where `./reporting.ts` argues a plain filtered read belongs when nothing
     joins or groups. */
  const holdings = (await scope.store.holdings.list())
    .filter((h) => h.isin != null && h.shares != null && h.accountId != null);

  const out: Reconciliation[] = [];
  for (const h of holdings) {
    const isin = h.isin!.toUpperCase();
    const accountId = h.accountId!;
    const shares = h.shares!;
    const recon = summed.get(`${accountId}\u0000${isin}`);
    // No trade history for this account is not a mismatch — a CSV source may
    // supply positions without trades, or trades only from a partial window.
    if (recon === undefined) continue;
    const delta = shares === 0 ? 0 : ((recon - shares) / shares) * 100;
    if (Math.abs(delta) > 1) {
      out.push({
        name: h.name, isin, accountId,
        reconstructed: recon, actual: shares, deltaPct: delta,
      });
    }
  }
  return out.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct));
}

/**
 * Dividend and interest receipts, which are return but not contribution.
 *
 * CONVERTED AT EACH RECEIPT'S OWN DATE, like the trades above it. This grouped by
 * date alone and summed raw amounts, so a dollar dividend entered the return
 * NUMERATOR as though it were a euro — the same 1:1 assumption `lotsFor` was
 * written to kill, two hundred lines further down the same file, on the figure
 * that decides whether a portfolio looks like it is beating the market.
 *
 * A RECEIPT WITH NO RATE IS DROPPED, and that is a smaller wrong than including
 * it unconverted: the return is understated by a dividend rather than overstated
 * by an arbitrary multiple. `lotsFor` reports its refusals against the security
 * they belonged to; income has no such home, and inventing one for a case the
 * ECB set has never produced would be machinery with nothing behind it.
 */
async function loadIncome(
  scope: Scope, rates: FxRates,
): Promise<Array<{ date: string; amount: number }>> {
  // Onto the port: `Reporting.performanceIncome()`, grouped by day and
  // currency exactly as this query was — `src/domain/reporting.ts` §
  // PerformanceIncome carries the dialect argument the SQL used to make
  // inline, including why the text match is now `lower(...)`-folded rather
  // than four explicitly-cased patterns.
  const rows = await scope.store.reports.performanceIncome();

  const byDate = new Map<string, number>();
  for (const r of rows) {
    const amount = toBase(r.amount, r.currency, r.date, rates);
    if (amount === null) continue;
    byDate.set(r.date, (byDate.get(r.date) ?? 0) + amount);
  }
  return [...byDate].map(([date, amount]) => ({ date, amount }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Price lookup per security, as a sorted array for as-of searching. */
type Series = { dates: string[]; closes: number[]; currency: string };

async function loadSeries(scope: Scope, securityIds: Set<string>): Promise<Map<string, Series>> {
  const out = new Map<string, Series>();
  /* ONTO THE PORT: symbol resolution against the shared `Securities.list()`,
     the same read `loadTrades` above and `src/lib/prices/sync.ts` already use
     to answer this, then `Prices.history()` per traded symbol — the query this
     replaced joined the two in SQL, which a shared table has no business doing
     inside a per-user statement. `close` IS THE FIELD TO READ HERE, not
     `adjClose`: this curve values today's position, and `./market.ts` §
     PriceHistoryPoint is explicit that the choice between the two is the
     caller's — `./buildBenchmark` below is the other half of that choice. */
  const securities = await scope.shared.securities.list();
  const symbolFor = new Map(securities.map((sec) => [sec.id, sec.symbol]));

  /* ONE READ FOR EVERY SYMBOL, NOT ONE PER SYMBOL. This was a loop awaiting
     `Prices.history()` once per traded security, which on SQLite is a function
     call each and on Postgres is a ROUND TRIP each: measured over a large
     database, 120 of them at 2.86 ms, 343 ms in total — 62% of
     `analysePerformance` and the largest single cost left on the overview once
     the claim-lookup indexes had landed.

     The rows are the same rows and the shape below is unchanged; only the
     number of statements moved. `../../domain/market.ts` § histories argues the
     `Map` and why a symbol with no closes is absent from it rather than
     present and empty — which is what the `continue` here relied on anyway. */
  const wanted = [...securityIds]
    .map((id) => [id, symbolFor.get(id)] as const)
    .filter((pair): pair is readonly [string, string] => pair[1] !== undefined);

  /* DEDUPLICATED, because two securities can resolve to one symbol — the same
     instrument held in two accounts is two rows with one ticker. A repeated
     symbol in the request would be harmless to the query and wasteful in the
     transfer. */
  const series = await scope.shared.prices.histories([...new Set(wanted.map(([, s]) => s))]);

  for (const [id, symbol] of wanted) {
    // A close of zero or less is a feed glitch, not a quote; the last real close carries instead.
    const rows = series.get(symbol)?.filter((r) => r.close > 0);
    if (!rows?.length) continue;
    out.set(id, {
      dates: rows.map((r) => r.date),
      closes: rows.map((r) => r.close),
      currency: rows[0]!.currency,
    });
  }
  return out;
}

/**
 * Last close on or before a date.
 *
 * Carrying the previous close forward is deliberate and has to be: exchanges
 * close on different days, and a portfolio spanning Xetra and a bond fund would
 * otherwise show phantom drops on every mismatched holiday.
 */
function closeAsOf(s: Series, date: string): number | undefined {
  let lo = 0, hi = s.dates.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.dates[mid]! <= date) { hit = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return hit >= 0 ? s.closes[hit] : undefined;
}

/**
 * Money-weighted return, by bisection on the net present value.
 *
 * Bisection rather than Newton-Raphson on purpose: Newton is faster but can
 * diverge on the irregular, sign-alternating flows a real portfolio produces,
 * and a silently divergent rate is worse than a slower certain one. 200
 * iterations over a bracket of -99%..+1000% converges well past display
 * precision.
 */
/**
 * A rate, or the reason there is none — one or the other, decided in one place.
 *
 * ONLY THE SOLVER KNOWS WHICH OF THREE THINGS HAPPENED, and for years the screen
 * printed one em dash for all of them under a caption describing what the figure
 * would have meant — so "not enough movements yet", "this portfolio has only ever
 * been paid into" and "no rate fits these flows" were the same blank space. The
 * first is a wait, the second is arithmetic, and the third is worth reporting; a
 * reader cannot tell them apart from an absence.
 */
export type MoneyWeighted = { rate: number } | { withheld: string };

export function moneyWeighted(flows: Array<{ date: string; amount: number }>): MoneyWeighted {
  if (flows.length < 2) {
    return { withheld: "needs at least two dated movements to measure between" };
  }
  const t0 = Date.parse(flows[0]!.date);
  const years = (d: string) => (Date.parse(d) - t0) / (365.25 * DAY);
  const npv = (rate: number) =>
    flows.reduce((s, f) => s + f.amount / Math.pow(1 + rate, years(f.date)), 0);

  // A sign change is required for a root to exist at all.
  const hasIn = flows.some((f) => f.amount > 0), hasOut = flows.some((f) => f.amount < 0);
  if (!hasIn || !hasOut) {
    return { withheld: "needs money in and money out — these flows all run one way" };
  }

  /* THE BRACKET IS ONLY EVER READ AT ITS LOW END, which the previous version kept
     a variable for anyway: `nhi` was assigned on every iteration, never read after
     the guard, and silenced with a `void nhi` at the bottom — a line whose whole
     job was to admit the state above it was dead. Removed now that the branches
     around it have tests, and the rates are unchanged to the last digit on five
     real-shaped histories including a negative one and a near-zero one. */
  let lo = -0.9999, hi = 10;
  let nlo = npv(lo);
  if (nlo * npv(hi) > 0) {
    return { withheld: "no rate between −99% and +1,000% fits these flows" };
  }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const nmid = npv(mid);
    if (Math.abs(nmid) < 1e-7) return { rate: mid * 100 };
    if (nlo * nmid < 0) hi = mid; else { lo = mid; nlo = nmid; }
  }
  return { rate: ((lo + hi) / 2) * 100 };
}

/**
 * How far a reconstruction may fall short of what is held before it is missing.
 *
 * The same one per cent `reconcilePositions` uses, and for the same reason: a
 * fractional share left over from a dividend reinvestment is not a gap in the
 * history, and warning about one teaches the reader to ignore the warning.
 */
const COVERAGE_TOLERANCE = 0.01;

/**
 * The accounts holding positions this curve leaves out, by id and name, once each.
 *
 * PER SECURITY, NOT PER ACCOUNT, and the difference is the whole of it. This
 * asked "does this account have any trades", which answered the right question
 * for as long as an account's holdings and its trades arrived together — and
 * then the crypto import made them deliberately separate. A coin purchase is
 * already in the bank feed as an ordinary debit, so the export enriches THAT
 * transaction rather than writing a second one, while the coin itself is a
 * position on a custody account. Trade on one account, holding on another, and
 * the old rule reported a position that is fully in the curve as absent from
 * every figure in it.
 *
 * `shares` in the walk below is keyed by security and nothing else, so the
 * honest question is whether the trades rebuild the quantity HELD. That also
 * catches something the account-level rule never could: the same instrument at
 * two brokers where only one supplied a history. Both accounts have trades, so
 * the old test passed, and the curve was short by the whole of the other
 * position.
 */
export async function uncoveredHoldingAccounts(
  scope: Scope, trades: Trade[],
): Promise<{ absent: Array<{ id: string; name: string }>; partial: Array<{ id: string; name: string }> }> {
  const rebuilt = new Map<string, number>();
  for (const t of trades) rebuilt.set(t.securityId, (rebuilt.get(t.securityId) ?? 0) + t.quantity);

  /* ONTO THE PORT: `HoldingStore.list()` and `AccountWrites.list()`, both
     already scoped to this user, rather than the join the query this replaced
     did in SQL. The account NAME is looked up the same way the query's
     `LEFT JOIN` did — `COALESCE(a.name, h.account_id)` becomes a map lookup
     with the id itself as the fallback, so a holding whose account has since
     been removed still reads as something rather than nothing. */
  const [holdingsRaw, accounts] = await Promise.all([
    scope.store.holdings.list(),
    scope.store.accounts.list(),
  ]);
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const held = holdingsRaw
    .filter((h): h is typeof h & { accountId: string } => h.accountId != null)
    .map((h) => ({
      isin: h.isin, name: h.name, assetClass: h.assetClass, symbolHint: h.symbolHint,
      shares: h.shares, accountId: h.accountId,
      account: accountName.get(h.accountId) ?? h.accountId,
    }));

  // Summed per security first: two holdings of the same instrument are one
  // position as far as the curve is concerned, and comparing either one alone
  // against the whole reconstruction reports a shortfall that is not there.
  const heldTotal = new Map<string, number>();
  for (const h of held) {
    if (h.shares == null || h.shares <= 0) continue;
    const id = securityKeyFor(h);
    heldTotal.set(id, (heldTotal.get(id) ?? 0) + h.shares);
  }
  /* THREE ANSWERS, NOT TWO, and the words differ because the facts do.
     ABSENT: no trade rebuilds any of it, so none of it is in the curve.
     PARTLY PRESENT: the trades rebuild SOME of it — a part short of what is held,
     or a sale larger than every purchase (`rebuilt < 0`, a short position) — so
     the curve carries what the trades say and it is not what is held. Calling the
     second "absent" was wrong twice: the rebuilt part IS in every figure, and for
     a negative one it is in them with the wrong sign. Found in testing, where
     coins sold for more than the trades ever bought read as "absent" while the
     curve carried them as short positions. */
  const absentIds = new Set<string>();
  const partialIds = new Set<string>();
  for (const [id, qty] of heldTotal) {
    const got = rebuilt.get(id) ?? 0;
    if (got >= qty * (1 - COVERAGE_TOLERANCE)) continue;
    (got === 0 ? absentIds : partialIds).add(id);
  }

  /* A HOLDING WITH NO SHARE COUNT FALLS BACK TO THE OLDER, COARSER QUESTION.
     `holdings.shares` is nullable — a broker that gives a valuation and no
     quantity — and there is then nothing to compare against the trade history.
     "Cannot compare" must not quietly become "covered": such a position is in the
     portfolio total and in none of the return figures, which is precisely
     what this warning is for. So where a quantity is missing, whether the
     account supplied any trades at all is the honest question left. */
  const tradedAccounts = new Set(trades.map((t) => t.accountId));
  const noCount = (h: (typeof held)[number]) => h.shares == null || h.shares <= 0;
  const absent = held.filter((h) => noCount(h)
    ? !tradedAccounts.has(h.accountId)
    : absentIds.has(securityKeyFor(h)));
  const partial = held.filter((h) => !noCount(h) && partialIds.has(securityKeyFor(h)));

  // Named rather than listed by id: an account created by the app rather than
  // by an import has a uuid for an id, and "9e24e0be-… holds positions" is a
  // sentence nobody can act on. The id travels beside it for a caller that has
  // to date the account (Wrapped).
  const accountsOf = (hs: typeof held) =>
    [...new Map(hs.map((h) => [h.accountId, { id: h.accountId, name: h.account }])).values()];
  return { absent: accountsOf(absent), partial: accountsOf(partial) };
}

/**
 * The window a performance walk covers. `from` defaults to the first trade and
 * `to` to today; both are inclusive ISO dates.
 *
 * `to` EXISTS FOR WRAPPED (#156): a year wrapped on 3 January still measures
 * 1 January to the Wrapped cutoff, so "ends today" cannot be the only end. Every
 * other caller passes none and gets exactly the walk it always had.
 */
export type PerformanceWindow = {
  from?: string; to?: string; benchmarkSymbol?: string; benchmarkLabel?: string;
};

export function analysePerformance(scope: Scope, opts: PerformanceWindow = {}): Promise<Performance | null> {
  // The single most expensive computation in the app: two thousand days across
  // a hundred instruments, each with an as-of lookup and an FX conversion.
  return memo(`performance:${scope.userId}:${opts.from ?? ""}:${opts.to ?? ""}:${opts.benchmarkSymbol ?? ""}`,
    () => computePerformance(scope, opts));
}

async function computePerformance(scope: Scope, opts: PerformanceWindow = {}): Promise<Performance | null> {
  const trades = await loadTrades(scope);
  const warnings: string[] = [];
  if (!trades.length) return null;

  const securityIds = new Set(trades.map((t) => t.securityId));
  const series = await loadSeries(scope, securityIds);
  /* ONCE, FOR THE WHOLE PASS. Below this runs a conversion per holding per day —
     two thousand days across a hundred instruments — and the note at the top of
     `cache.ts` about that being the expensive loop in this app is why the rate
     table is not re-read inside it. */
  const rates = (await loadFxRates(scope));

  /* THE TRADES' MONEY IS CONVERTED HERE, each at its OWN date, the way `lotsFor`
     converts the same trades for the cost basis. Until khipu-private#162 this walk converted
     only the VALUE of each holding and summed `t.amount` raw into `invested`,
     `cashFlow` and the XIRR flows — so a purchase in another currency entered
     the cost as a euro figure of the same size. The curve looked ordinary; the
     gain and the return were wrong by whatever the currency was worth, and
     nothing on screen betrayed it. (The `lotsFor` note above describes the lots
     path only; this is the curve's own conversion.)

     A TRADE WITH NO RATE IS REFUSED, NOT COUNTED RAW AND NOT COUNTED AS ZERO:
     its MONEY leaves the walk (its quantity stays), and `tradesWithheld` says
     which trades and why, so the figures built on them are withheld rather than plausible. */
  const refused: Trade[] = [];
  const priced: Trade[] = [];
  /* EVERY TRADE'S QUANTITY STILL COUNTS, ONLY ITS MONEY IS REFUSED. A share
     count needs no exchange rate, and dropping the trade whole understated the
     position — and so `currentValue` and the value curve — silently. `walk`
     carries the quantity of all of them, with the refused ones at an amount of
     0 that is never read as a figure: every figure it could distort is
     withheld below. */
  const walk: Trade[] = [];
  for (const t of trades) {
    const amount = toBase(t.amount, t.currency, t.date, rates);
    if (amount === null) { refused.push(t); walk.push({ ...t, amount: 0 }); }
    else { priced.push({ ...t, amount }); walk.push({ ...t, amount }); }
  }
  const tradesWithheld = refused.length
    ? `${refused.length} trade${refused.length === 1 ? "" : "s"} could not be converted to the ` +
      `reporting currency (no rate for ${[...new Set(refused.map((t) => t.currency))].join(", ")} on ` +
      `${[...new Set(refused.map((t) => t.date))].sort().slice(0, 3).join(", ")}` +
      `${new Set(refused.map((t) => t.date)).size > 3 ? ", …" : ""}), so what was paid in, the ` +
      `gain and the returns would each be wrong by an unknown amount`
    : undefined;

  /* NAMES FOR EVERY WARNING THAT POINTS AT INSTRUMENTS. A bare count of traded
     instruments with no price history left the reader to find which ones, and
     the uncovered-accounts warning below already names what it means. */
  const names = new Map((await scope.shared.securities.list()).map((sec) => [sec.id, sec.name]));
  const labelOf = (id: string) => instrumentLabel(id, names.get(id));

  const missing = [...securityIds].filter((id) => !series.has(id));
  if (missing.length) {
    warnings.push(
      `${missing.length} traded instrument${missing.length === 1 ? " has" : "s have"} no price ` +
      `history (${nameList(missing.map(labelOf))}), so ${missing.length === 1 ? "it is" : "they are"} ` +
      `excluded from the value curve. Run a price sync, or set the symbol by hand in Settings.`,
    );
  }

  // WHAT THIS CURVE CANNOT SEE.
  //
  // Returns are reconstructed from trades, so a position no trade rebuilds
  // contributes to today's portfolio and to nothing here. Saying so matters: a
  // curve labelled "your portfolio" that silently covers 80% of it is a more
  // convincing lie than no curve.
  const uncovered = await uncoveredHoldingAccounts(scope, trades);
  /* BOTH KINDS: a position the trades only partly rebuild leaves a return as wrong as
     one they do not rebuild at all, so a caller that withholds on this sees either. */
  const uncoveredAccounts = [...new Map([...uncovered.absent, ...uncovered.partial].map((a) => [a.id, a])).values()];
  const namesOf = (accounts: Array<{ id: string; name: string }>) => [...new Set(accounts.map((a) => a.name))].join(", ");
  if (uncovered.absent.length) {
    warnings.push(
      `${namesOf(uncovered.absent)} hold positions the trade history cannot rebuild, so those ` +
      `positions are absent from the curve and from every return figure here — though they ` +
      `are still counted in the portfolio totals above. Import a full transaction export ` +
      `for them to include them.`,
    );
  }
  if (uncovered.partial.length) {
    warnings.push(
      `${namesOf(uncovered.partial)} hold positions the trade history only partly rebuilds ` +
      `(it sold more than it bought, or bought less than is held), so those positions are ` +
      `partly present in the curve and in every return figure here, at the quantity the trades ` +
      `give rather than the quantity held. Import a full transaction export to complete them.`,
    );
  }

  const start = opts.from ?? trades[0]!.date;
  const end = opts.to ?? iso(Date.now());
  /* A FLOW AFTER `to` IS NOT IN THE WINDOW. The day loop below never reaches
     one, but the XIRR flows are filtered by date rather than walked, so they say
     so here. Only when `to` is given: without it the filter is the old one, and a
     trade dated after today (a pending settlement) is still a flow as it was. */
  const inWindow = (date: string) => date >= start && (opts.to === undefined || date <= end);

  // One point per calendar day. Simpler than a trading calendar, and the
  // as-of lookup makes non-trading days flat rather than missing.
  const dates: string[] = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += DAY) dates.push(iso(t));

  const income = await loadIncome(scope, rates);
  const incomeByDate = new Map<string, number>();
  for (const i of income) incomeByDate.set(i.date, (incomeByDate.get(i.date) ?? 0) + i.amount);

  const tradesByDate = new Map<string, Trade[]>();
  for (const t of walk) tradesByDate.set(t.date, [...(tradesByDate.get(t.date) ?? []), t]);

  const shares = new Map<string, number>();
  // Trades before the window still count towards the opening position.
  for (const t of walk) if (t.date < start) {
    shares.set(t.securityId, (shares.get(t.securityId) ?? 0) + t.quantity);
  }

  const points: ValuePoint[] = [];
  let invested = walk.filter((t) => t.date < start).reduce((s, t) => s - t.amount, 0);
  let index = 100;
  let prevValue: number | null = null;
  let dividendsReceived = 0;
  // `DatedReturn`, not the same two fields spelled out again: the date is not
  // decoration here, it is what `annualisedVol` annualises by.
  const dailyReturns: DatedReturn[] = [];
  /* DAYS THIS CURVE CANNOT VALUE: a rebuilt quantity below zero, or a portfolio
     worth nothing or less while something in it was priced. Collected so the
     refusal can say which instruments and from when, rather than the walk
     deciding silently — it used to price a negative share count at a real close
     and then stop the index at the first non-positive value, which drew a frozen
     line as a flat market. */
  const shortIds = new Set<string>();
  let badDays = 0, nonPositiveDays = 0, firstBad: string | undefined;
  /* WHAT THE LAST DAY HOLDS THAT A VALUE CANNOT CARRY: today's value rests on
     today's quantities and prices alone, so it is judged on its own day and not on
     whether some earlier day of the walk was bad. */
  let lastDay = { shorts: [] as string[], nonPositive: false };

  for (const date of dates) {
    // Apply the day's trades BEFORE valuing: a purchase made today is held
    // today, and its cost is a contribution, not a gain.
    let cashFlow = 0;
    for (const t of tradesByDate.get(date) ?? []) {
      shares.set(t.securityId, (shares.get(t.securityId) ?? 0) + t.quantity);
      cashFlow += -t.amount;            // buy: amount is negative → inflow positive
    }
    invested += cashFlow;

    /* COUNT WHAT COULD NOT BE PRICED, rather than only skipping it.
       Each `continue` below is a holding this day's value does not include, and
       the curve carries on looking like the whole portfolio. One tile could
       absorb that behind the warning above it; a matrix of eighty cells cannot,
       because the gap is not spread evenly — 30 of 120 traded instruments here
       have prices that begin after their first trade, so entire years are
       reconstructed from a subset and the later ones are not. */
    let value = 0, unpriced = 0, held = 0, shortToday = false;
    const pricedShorts: string[] = [];
    for (const [id, qty] of shares) {
      if (Math.abs(qty) < 1e-9) continue;
      const short = qty < -SHORT_QUANTITY;
      if (short) { shortIds.add(id); shortToday = true; }
      const s = series.get(id);
      const px = s ? closeAsOf(s, date) : null;
      const eur = s && px != null ? toBase(px * qty, s.currency, date, rates) : null;
      /* A SHORT NOBODY CAN PRICE IS IN NO VALUE AND IS NOT A POSITION MISSING FROM
         ONE: there is no quantity held to be unpriced, and counting it as one
         withheld today's value over an instrument the value never contained. The
         day is still bad (above), so the returns refuse it. */
      if (short && eur == null) continue;
      held++;
      if (eur == null) { unpriced++; continue; }
      value += eur;
      if (short) pricedShorts.push(id);
    }

    /* ZERO IS LEGITIMATE WHEN NOTHING IS HELD (a position sold in full) and when
       nothing held could be priced — `unpriced` already says the second. What is
       not legitimate is a total at or below zero over positions that WERE priced. */
    const nonPositive = value <= 0 && held > unpriced;
    lastDay = { shorts: pricedShorts, nonPositive };
    if (shortToday || nonPositive) {
      badDays++;
      if (nonPositive) nonPositiveDays++;
      firstBad ??= date;
    }

    const div = incomeByDate.get(date) ?? 0;
    dividendsReceived += div;

    // Time-weighted: remove the contribution from the numerator so paying money
    // in never registers as a gain. Income is added back because a distribution
    // leaving the portfolio is return, not loss.
    if (prevValue != null && prevValue > 0) {
      const r = (value + div - cashFlow) / prevValue - 1;
      if (Number.isFinite(r) && Math.abs(r) < 1) {
        index *= 1 + r;
        if (r !== 0) dailyReturns.push({ date, r });
      }
    }
    prevValue = value;
    points.push({
      date, value: Math.round(value * 100) / 100,
      invested: Math.round(invested * 100) / 100, index,
      ...(unpriced > 0 ? { unpriced, held } : {}),
    });
  }

  if (!points.length) return null;

  // Drawdown on the INDEX. On the value curve, monthly contributions mask
  // falls: a portfolio can drop 30% while its balance still rises.
  let peak = points[0]!.index, maxDd = 0;
  let ddFrom: string | undefined, ddTo: string | undefined, peakDate = points[0]!.date;
  for (const p of points) {
    if (p.index > peak) { peak = p.index; peakDate = p.date; }
    const dd = (p.index / peak - 1) * 100;
    if (dd < maxDd) { maxDd = dd; ddFrom = peakDate; ddTo = p.date; }
  }

  /* The day-set rule is this function's; the arithmetic is shared with the
     benchmark comparison. Two copies of a standard deviation is how the same
     word ends up meaning two things in one stat row. */
  const volatility = annualisedVol(dailyReturns);

  const sorted = [...dailyReturns].sort((a, b) => a.r - b.r);
  const worst = sorted[0], best = sorted.at(-1);

  const twr = points.at(-1)!.index / 100 - 1;
  const spanYears = (Date.parse(points.at(-1)!.date) - Date.parse(points[0]!.date)) / (365.25 * DAY);

  const currentValue = points.at(-1)!.value;
  const totalInvested = points.at(-1)!.invested;

  // XIRR over real cash flows, closed out with the end date's value as a final inflow.
  const flows: Array<{ date: string; amount: number }> = [
    ...priced.filter((t) => inWindow(t.date)).map((t) => ({ date: t.date, amount: t.amount })),
    ...income.filter((i) => inWindow(i.date)).map((i) => ({ date: i.date, amount: i.amount })),
    { date: points.at(-1)!.date, amount: currentValue },
  ].sort((a, b) => a.date.localeCompare(b.date));

  const benchmark = opts.benchmarkSymbol
    ? await buildBenchmark(
      scope, opts.benchmarkSymbol, opts.benchmarkLabel ?? opts.benchmarkSymbol, points,
    )
    : undefined;

  /* WHEN A TRADE'S MONEY IS MISSING THE INDEX IS BROKEN, not only the totals:
     on the refused trade's day a purchase has no cash flow to subtract, so it
     reads as a gain. Everything derived from the index goes with it — the
     monthly matrix, the best and worst day, the benchmark and its comparison —
     and the numeric ones (`twr`, drawdown, volatility) are withheld by the
     consumers from `tradesWithheld`. `currentValue` and the curve's VALUES stay:
     they rest on quantities and prices, which this did not touch. */
  const curveWithheld = badDays > 0
    ? (shortIds.size > 0
      ? `The trade history sells more of ${nameList([...shortIds].map(labelOf))} than it ever ` +
        `bought, so from ${firstBad} the curve would hold a negative quantity of ` +
        `${shortIds.size === 1 ? "it" : "them"}${nonPositiveDays > 0 ? " and the portfolio would " +
        "value below zero" : ""}. A position cannot be held short here, so the value curve and ` +
        `every return figure built on it are withheld. Import the purchases or transfers in that ` +
        `are missing.`
      : `The portfolio values at or below zero on ${nonPositiveDays} days from ${firstBad}, which ` +
        `no portfolio held for real does, so the value curve and every return figure built on ` +
        `it are withheld.`)
    : undefined;
  const valueWithheld = lastDay.shorts.length > 0 || lastDay.nonPositive
    ? (lastDay.shorts.length > 0
      ? `The trade history sells more of ${nameList(lastDay.shorts.map(labelOf))} than it ever ` +
        `bought, so today's value would count a negative quantity of ` +
        `${lastDay.shorts.length === 1 ? "it" : "them"}. A position cannot be held short here, ` +
        `so the value is withheld. Import the purchases or transfers in that are missing.`
      : `The portfolio values at or below zero today, which no portfolio held for real does, so ` +
        `its value is withheld.`)
    : undefined;
  const withheld = [tradesWithheld, curveWithheld].filter((r) => r !== undefined).join(" ") || undefined;
  const indexBroken = withheld !== undefined;
  return {
    points, twr: twr * 100,
    twrAnnualised: spanYears >= 1 ? (Math.pow(1 + twr, 1 / spanYears) - 1) * 100 : undefined,
    mwr: moneyWeighted(flows),
    maxDrawdown: maxDd, maxDrawdownFrom: ddFrom, maxDrawdownTo: ddTo,
    volatility,
    bestDay: best && !indexBroken ? { date: best.date, pct: best.r * 100 } : undefined,
    worstDay: worst && !indexBroken ? { date: worst.date, pct: worst.r * 100 } : undefined,
    currentValue, totalInvested,
    absoluteGain: currentValue - totalInvested + dividendsReceived,
    dividendsReceived,
    ...(withheld ? { tradesWithheld: withheld } : {}),
    ...(tradesWithheld ? { moneyWithheld: tradesWithheld } : {}),
    ...(curveWithheld ? { curveWithheld } : {}),
    ...(valueWithheld ? { valueWithheld } : {}),
    ...(uncoveredAccounts.length ? { uncoveredAccounts } : {}),
    warnings, benchmark: indexBroken ? undefined : benchmark,
    byMonth: indexBroken ? [] : monthlyReturns(points),
    /* The comparison walks the two series it is handed and nothing else — no
       second pass over trades, prices or FX. Both arrays are already built. */
    risk: benchmark && !indexBroken ? compareRisk(points, benchmark.points, benchmark.label) : undefined,
  };
}

/**
 * A benchmark rebased to 100 on the portfolio's own start date.
 *
 * Uses ADJUSTED closes: comparing a portfolio whose dividends are counted as
 * return against an index measured on price alone would hand the portfolio a
 * free win of roughly two percent a year.
 */
async function buildBenchmark(
  scope: Scope, symbol: string, label: string, portfolio: ValuePoint[],
): Promise<BenchmarkSeries | undefined> {
  /* ONTO THE PORT: `Prices.history()`, the same shared read `loadSeries` above
     uses — and here `adjClose ?? close` is the CALLER's choice the port
     deliberately leaves open. `./market.ts` § PriceHistoryPoint: a distributing
     index compared on raw price alone reads every payout as a fall, which is
     why this is the one reader of the pair that prefers the adjusted figure. */
  const rows = (await scope.shared.prices.history(symbol)).filter((r) => r.close > 0);
  if (rows.length < 2) return undefined;

  const s: Series = {
    dates: rows.map((r) => r.date),
    closes: rows.map((r) => r.adjClose ?? r.close),
    currency: rows[0]!.currency,
  };
  const startDate = portfolio[0]!.date;
  const base = closeAsOf(s, startDate);
  if (!base) return undefined;

  /* Which dates the index really has a close for. `closeAsOf` answers "what
     was it worth on this date" by walking backwards, which is what the chart
     needs and which erases the difference between a day that did not move and a
     day nobody looked. The set below puts that difference back. */
  const traded = new Set(rows.map((r) => r.date));
  const points: BenchmarkPoint[] = portfolio.map((p) => {
    const px = closeAsOf(s, p.date) ?? base;
    return {
      date: p.date, index: (px / base) * 100,
      ...(traded.has(p.date) ? {} : { carried: true as const }),
    };
  });
  return { symbol, label, points, totalReturn: points.at(-1)!.index - 100 };
}
