/**
 * The market-data tables, which belong to nobody, and the one correction to
 * them that belongs to somebody.
 *
 * THEY GO ON THE GLOBAL STORE AND `./store.ts` PREDICTED THIS TICKET WOULD PUT
 * THEM THERE. That file: "Prices, splits, FX rates, securities and the logo
 * cache carry no `user_id` and must stay shared, or every user pays to fetch
 * the same history… Their port is `./global.ts`, which khipu-private#143 opened with FX
 * writes… prices, splits, securities and the logo cache join it with the
 * batches that migrate them." This is that batch for the first three. The logo
 * cache has no caller here and is deliberately still absent, for the reason
 * `./global.ts` gives about declaring a port before there is a caller to shape
 * it.
 *
 * `securities` IS GLOBAL AND `security_overrides` IS NOT, WHICH IS THE ONE
 * SPLIT IN THIS FILE WORTH THE WORDS. An ISIN-to-ticker mapping is shared
 * knowledge and — decisively — `prices` joins `securities` on symbol, so had
 * `securities` gained a `user_id` that join would return nothing for anyone but
 * the owner and the whole value curve would vanish into a "no price history"
 * warning rather than erroring. But WHICH LISTING of an instrument a person
 * holds is emphatically personal: the same ISIN trades on Xetra in euros and in
 * London in pence, and picking the wrong one is a hundredfold error that looks
 * entirely plausible on screen. So the global row carries a best-effort default
 * and the override carries the correction, on the scoped store where it cannot
 * be read without a user.
 *
 * THE COUNT IS CAST IN THE QUERY ON POSTGRES AND THAT IS NOT A DETAIL.
 * `count(*)` is `bigint` there and `pg` hands a `bigint` back to JavaScript as
 * a STRING, so `closes()` below would answer `101` from one adapter and `"101"`
 * from the other — and `"101" >= 101` is true while `"99" >= 101` is false,
 * which means the benchmark picker would work by accident until the day a
 * string comparison went the other way. `./reporting.ts` argues at length why
 * the cast belongs in the SQL rather than in a `Number()`: a mapper fixes the
 * query it was written for and not the next one.
 *
 * Row shapes declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/* --------------------------------- prices -------------------------------- */

/** One day's close for one symbol, in the symbol's OWN quote currency. */
export type Close = {
  date: string;
  close: number;
  /**
   * The currency the SYMBOL quotes in, which travels with every price.
   *
   * AGENTS.md § Non-negotiables: "Currency travels with every price. Summing a
   * USD quote and a EUR quote produces a number that means nothing and looks
   * fine." It is on this row rather than looked up beside it for that reason.
   */
  currency: string;
};

/** A close as a provider hands it over, before it is filed under a symbol. */
export type NewClose = {
  date: string;
  close: number;
  /**
   * Adjusted for dividends and splits, where the provider gives one.
   *
   * BOTH ARE STORED BECAUSE THEY ANSWER DIFFERENT QUESTIONS and swapping them
   * is silent. `close` is what the position is WORTH — the only honest input to
   * a market value. `adjClose` is what the investment RETURNED; using a raw
   * close for a distributing ETF reports every distribution as a price fall and
   * understates performance for years.
   */
  adjClose?: number | null;
};

/**
 * One stored day, exactly as `record` wrote it, for a caller that walks a
 * whole series rather than asking for its latest point or its length.
 *
 * ADDED BY wip/147-portfolio, migrating `src/lib/performance.ts` off
 * `scope.db.$client.prepare`. Neither existing read fits: `latest` is one row
 * and `closes` is a count, and both callers below want the whole series.
 *
 * BOTH PRICE FIELDS ARE HERE AND THE CHOICE BETWEEN THEM IS THE CALLER'S. This
 * port already carries that argument once for `NewClose.adjClose`: `close`
 * VALUES the position and `adjClose` MEASURES the investment, and a fold that
 * picked one before handing the row over would bake that choice into every
 * caller — including one that wants the other answer. `src/lib/performance.ts`
 * is exactly that pair: the value curve reads `close`, because a position is
 * worth what it is worth; a benchmark comparison reads
 * `adjClose ?? close`, because a distributing index compared on raw price alone
 * would read every payout as a fall. One shape, two readers, two decisions.
 */
export type PriceHistoryPoint = {
  date: string;
  close: number;
  adjClose: number | null;
  /** What the SYMBOL quotes in. Travels with every row — see `Close`. */
  currency: string;
};

/**
 * One symbol's newest close, with how much history stands behind it.
 *
 * A `Close` AND A COUNT, WHICH IS EXACTLY WHAT THE SETTINGS TABLE PRINTS PER
 * ROW: the last price, the day it is from, and "1,204 days" as the evidence
 * that the instrument is really being priced rather than resolved and
 * forgotten. They are one row here because they came from one statement — see
 * `summaries()` for why that matters more than the two reads being tidy apart.
 */
export type PriceSummary = Close & {
  /** How many closes are stored. `::int` on Postgres — see the header. */
  days: number;
};

/** A share split: shares after, per share before. 10 for a 10-for-1. */
export type SplitEvent = {
  date: string;
  ratio: number;
};

/** The shared daily-close table, read and written. */
export interface Prices {
  /**
   * The most recent positive stored close for each of several symbols.
   *
   * ONE ROUND TRIP (#136). `valueHoldings` asked once per holding: 500 round
   * trips on Postgres for 500 symbols. A SYMBOL WITH NO POSITIVE CLOSES IS ABSENT from
   * the map rather than present with a zero, because never priced is a
   * different fact from priced at nothing. An empty list is an empty map.
   *
   * ONE ROW PER SYMBOL FROM THE DATABASE AND NOT THE HEAD OF A SERIES, because
   * the alternative is pulling years of daily closes across the wire to read
   * the last of them. `date` is `NOT NULL` and part of the primary key, so the
   * NULL-ordering divergence AGENTS.md records (NULLs first on SQLite, last on
   * Postgres) cannot reach the ordering.
   */
  latestMany(symbols: string[]): Promise<Map<string, Close>>;

  /**
   * The last date a close is stored for, per symbol; absent for none.
   *
   * INCLUDES NONPOSITIVE CLOSES UNLIKE `latestMany()`, because the price
   * sync asks this question for every symbol it is about to fetch and cares
   * about nothing else: it re-fetches from a few days before the last stored
   * close so a late correction still lands. Folding the two would read a close
   * and a currency to compare a string.
   */
  lastDates(symbols: string[]): Promise<Map<string, string>>;

  /**
   * How many closes are stored for a symbol.
   *
   * A COUNT, AND THEREFORE AN `::int` ON POSTGRES. See the block comment: this
   * is the method where a `bigint`-as-a-string would have decided which
   * benchmarks the app offers, by string comparison, plausibly.
   */
  closes(symbol: string): Promise<number>;

  /**
   * The whole stored series for one symbol, oldest first.
   *
   * See `PriceHistoryPoint` for why both price fields travel together rather
   * than one being chosen here. `date` is `NOT NULL` and half the primary key,
   * so the NULLs-first-on-SQLite divergence cannot reach this `ORDER BY`.
   */
  history(symbol: string): Promise<PriceHistoryPoint[]>;

  /**
   * The stored series for several symbols at once, each oldest first.
   *
   * ONE ROUND TRIP, AND THAT IS THE WHOLE POINT. `performance.ts` § loadSeries
   * wants every traded symbol's curve and asked for them one at a time,
   * awaited in sequence. On SQLite a statement is a function call and the loop
   * was invisible; on Postgres each one is a round trip, measured at 120 of
   * them over a large database — 2.86 ms each, 343 ms, 62% of
   * `analysePerformance` and the largest single cost left on the overview once
   * the claim-lookup indexes had landed. This is the shape ADR-0004 warns
   * about: a loop that is free on one adapter and the dominant cost on the
   * other.
   *
   * A `Map`, AND A SYMBOL WITH NO CLOSES IS ABSENT FROM IT rather than present
   * with an empty array. That is what one grouped query can honestly report —
   * a symbol with no rows produces no rows to group — and it matches what
   * `loadSeries` does with the answer, which is to skip it.
   *
   * `history()` SURVIVES ALONGSIDE THIS. The price sync reads one symbol at a
   * time because it fetches one symbol at a time, and giving it a batch call
   * for a single series would be a wider query for no reason.
   */
  histories(symbols: string[]): Promise<Map<string, PriceHistoryPoint[]>>;

  /**
   * The newest close and the stored day count, for several symbols at once.
   *
   * TWO ROUND TRIPS PER SYMBOL WERE THE SETTINGS PAGE. `listSecurities` awaited
   * `latest(symbol)` and then `closes(symbol)` for every security a reader
   * holds — 120 of them on a large database, so 240 statements in sequence
   * to draw one table. It is `histories()`'s lesson a second time and khipu-private#188 is
   * where it was measured: free-looking on SQLite at 59 ms, and the same loop
   * at Postgres's 2.86 ms a round trip is most of a second of a page that is
   * meant to be configuration.
   *
   * `latestMany()` AND `closes()` BOTH SURVIVE, and not out of politeness.
   * Valuing wants no day count, and `closes()` is asked on its own by the
   * benchmark picker, which wants a length and no price at all.
   *
   * A `Map`, AND A SYMBOL WITH NO CLOSES IS ABSENT FROM IT rather than present
   * with a zero. That is what one grouped query can honestly report, and it is
   * the distinction the caller needs: never priced is a different sentence from
   * priced at nothing.
   */
  summaries(symbols: string[]): Promise<Map<string, PriceSummary>>;

  /**
   * Store closes for one symbol, replacing any already held for the same day.
   *
   * REPLACING, NOT IGNORING, for the reason `./global.ts` § record gives one
   * table along: the sync deliberately re-requests the last few days on every
   * run because a published close can be revised, and `DO NOTHING` would freeze
   * the first answer for ever.
   *
   * ONE CALL, ONE TRANSACTION, AND THE CURRENCY IS A PARAMETER RATHER THAN A
   * COLUMN ON EACH ROW. A series is one symbol's history and a symbol quotes in
   * one currency; putting it on every row would invite a batch that half
   * changed its mind. A statement per day is hundreds of round trips on
   * Postgres and hundreds of chances on SQLite for the valuation query to read
   * a half-written series.
   */
  record(symbol: string, closes: NewClose[], currency: string): Promise<number>;
}

/** One split, named by the symbol it restates. Read-side sibling of `SplitEvent`. */
export type StoredSplit = SplitEvent & { symbol: string };

/** The shared split table. Share counts, never prices. */
export interface PriceSplits {
  /**
   * Every split ever recorded, across every symbol, oldest first.
   *
   * UNFILTERED BY SYMBOL, AND THAT IS THE ONE CALLER'S SHAPE RATHER THAN A
   * DEFAULT. `src/lib/performance.ts` § loadTrades restates a decade of trade
   * quantities against whichever symbol each one turns out to be, before it
   * knows which symbols it will need — so "give me symbol X's splits" is not
   * the question that caller can ask first. A table of a few hundred rows read
   * once is cheaper than a query per traded instrument, which is what the
   * alternative costs.
   *
   * ADDED BY wip/147-portfolio. No caller read this table before: the price
   * sync only ever WRITES splits, over the full history, for the reason below.
   */
  list(): Promise<StoredSplit[]>;

  /**
   * Store split events for a symbol, replacing any held for the same day.
   *
   * THE CALLER FETCHES THESE OVER THE FULL HISTORY AND NEVER THE INCREMENTAL
   * WINDOW, which is a property of the caller and is recorded here because this
   * is where it lands. AGENTS.md § Traps → Market data: "Split events must be
   * fetched over the FULL history, never the incremental price window — a split
   * is a fact about trades already recorded, so asking for the last five days
   * returns nothing and silently leaves every past quantity wrong." It is what
   * happened: the table stayed empty through a full sync while four positions
   * reconciled 11–63% short.
   */
  record(symbol: string, events: SplitEvent[]): Promise<void>;
}

/* ------------------------------- securities ------------------------------ */

/** One tradeable instrument, shared by everybody who holds it. */
/**
 * This reader's import files a security under one class while pricing routes on
 * another (ADR-0041): `mine` is the reader's, `routed` the shared row's. One type
 * for the read (`readerSecurities`), the Operation's row and the settings card.
 */
export type ClassConflict = { mine: string; routed: string };

export type Security = {
  /**
   * The ISIN, or a synthetic key namespaced by what it was derived from.
   *
   * `src/lib/prices/sync.ts` § securityKeyFor mints all three and is the only
   * place that decides: an ISIN where somebody else guarantees the identifier,
   * `coin:BTC` for a coin, `name:<name>` as the last resort.
   */
  id: string;
  isin: string | null;
  name: string;
  /** The provider symbol, e.g. `VWCE.DE`. Null until resolution succeeds. */
  symbol: string | null;
  /** What the SYMBOL quotes in, not what the portfolio reports in. */
  currency: string | null;
  /** Which provider resolved and prices this symbol. */
  provider: string | null;
  assetClass: string | null;
  sector: string | null;
  exchange: string | null;
  resolvedAt: string | null;
  /** Why resolution failed, so a screen can say better than "no price". */
  resolveError: string | null;
};

/** What resolution writes back onto a security once a listing is found. */
export type Resolution = {
  symbol: string;
  currency: string | null;
  exchange: string | null;
  provider: string;
  /** `YYYY-MM-DD`. */
  resolvedAt: string;
};

/** The shared instrument table, read and written. No identity, and none to be had. */
export interface Securities {
  /** Every security there is. A few hundred rows, read whole by every caller. */
  list(): Promise<Security[]>;

  /** One, by the key `securityKeyFor` minted. */
  find(id: string): Promise<Security | undefined>;

  /**
   * File an instrument, refreshing only what an import is entitled to change.
   *
   * NEVER THE SYMBOL, and that is the whole reason this is not a spread. A
   * human may have corrected the listing, and an import must not quietly undo
   * that — the correction changed the settings table and nothing else for long
   * enough that `resolvedSymbols` had to be written to fix it.
   *
   * AND NEVER A CLASS ALREADY KNOWN, WHOEVER SENDS ANOTHER. `assetClass` is
   * what routes a coin to the crypto price provider, and this row is every
   * reader's. It was coalesced INCOMING over stored, so any non-null class won,
   * `unknown` included: one reader importing an ISIN another holds, as a coin,
   * repointed the other's pricing, and the last reader to sync decided every
   * reader's fund-or-share treatment (ADR-0041). Now it is STORED over
   * incoming: the first class learned stays, a later import fills it only while
   * it is null, and the caller sends null for `unknown`. A reader whose import
   * says otherwise keeps their own class in `SecurityLabels` and is told the
   * two disagree.
   *
   * AND NEVER THE NAME AFTER THE FIRST. What a reader calls an instrument is
   * theirs and lives in `SecurityLabels`; the name here is the one it was first
   * filed under, and no reader-facing read takes it.
   */
  upsert(security: { id: string; isin: string | null; name: string; assetClass: string | null }):
    Promise<void>;

  /**
   * Record a successful resolution, and clear any previous failure, ONLY WHILE
   * THE ROW IS UNRESOLVED. True when this call wrote it; false when the row
   * already had a symbol and nothing was written.
   *
   * THE PORT PROMISES THE ANSWER, NOT THE CALLER'S FILTER. The price sync picks
   * its pending rows in memory and then makes a network call per row, so two
   * readers' syncs overlapping in that window both "resolve" the same shared
   * row, and an unconditional UPDATE let the second replace the listing and
   * currency every reader is priced on (F-da5c13f792). Compare-and-set on
   * `symbol IS NULL` makes the first resolution stick whoever races it; a
   * reader who needs another listing has `SecurityOverrides`, which is theirs.
   */
  resolve(id: string, resolution: Resolution): Promise<boolean>;

  /** Record why resolution failed, leaving everything else alone. */
  fail(id: string, reason: string): Promise<void>;

  /**
   * Forget a resolution, so the next sync resolves the instrument again from scratch.
   *
   * THE PROVIDER GOES WITH THE SYMBOL, and that is the whole point. `routing.ts` lets
   * a stored provider outrank the class, so clearing only the symbol would queue the
   * instrument for resolution at the provider that resolved it wrongly. Written for
   * the repair of coins that were once priced as an unrelated listing
   * (`src/lib/binance-repair.ts`); a per-user correction in `security_overrides` is a
   * different table and is not touched.
   */
  unresolve(id: string): Promise<void>;
}

/* ---------------------------- the correction ----------------------------- */

/** One reader's correction to which listing of an instrument they hold. */
export type SecurityOverride = {
  userId: string;
  securityId: string;
  /** The listing this user actually holds. */
  symbol: string;
  /** `YYYY-MM-DD`, or null for an override written before the column existed. */
  setAt: string | null;
  /**
   * The provider that verified or resolved `symbol`, and so the one that prices
   * it. Null for an override written before the column existed: priced where
   * the reader's route sends it.
   */
  provider: string | null;
};

/**
 * The per-user listing correction. On the SCOPED store, unlike `Securities`.
 *
 * The block at the top of this file argues why these two are on different
 * stores. The short version: the mapping is shared knowledge and the choice of
 * exchange is not, and a hundredfold pence error looks entirely plausible.
 */
export interface SecurityOverrides {
  /** Every correction this scope has made, as `securityId` → `symbol`. */
  list(): Promise<SecurityOverride[]>;

  /**
   * Record a correction this reader made by hand, replacing any previous one.
   *
   * REPLACING: a reader correcting the same instrument twice means the second
   * answer, and `DO NOTHING` would leave them staring at the first with no way
   * to change it.
   */
  set(securityId: string, symbol: string, setAt: string, provider: string): Promise<void>;

  /**
   * Pin a correction only if this reader has none, and never overwrite one.
   *
   * THE ONE METHOD THAT IGNORES ITS CONFLICT, AND IT IS NOT `set` BY MISTAKE.
   * Resolution pins the answer here when a BROKER TICKER steered it, because
   * that ticker is evidence about this reader's listing and nobody else's —
   * otherwise the next user to sync the same shared row overwrites the global
   * symbol with their own exchange and silently reprices this reader's position
   * in another currency. But a pin is not a correction the reader made, so it
   * must never replace one that is: `set` is the reader's, this is the sync's,
   * and the reader outranks the sync.
   *
   * Resolution also pins, instead of writing the shared row, an answer only
   * this reader's input produced: one found on the reader's own route, or only
   * by searching their own name (ADR-0041, Consequences).
   */
  pin(securityId: string, symbol: string, setAt: string, provider: string): Promise<void>;

  /** Forget a correction, so the next sync resolves the instrument again. */
  clear(securityId: string): Promise<void>;
}

/* ------------------------------ the labels ------------------------------- */

/** What one reader's imports say a security is. */
export type SecurityLabel = {
  userId: string;
  securityId: string;
  /** The name this reader's import gave it. */
  name: string;
  /** The class this reader's import gave it, or null when none ever said. */
  assetClass: string | null;
};

/**
 * One reader's name and class for each security. On the SCOPED store.
 *
 * THE SHARED ROW IS EVERY READER'S AND THIS IS ONE READER'S (ADR-0041). The
 * shared `securities` row used to take both fields from whichever reader synced
 * last, so a reader could rename another's instrument and reroute its pricing.
 * Now the shared row keeps the first class it learned, for routing, and what a
 * reader's import says lives here, where it changes that reader's view and no
 * one else's.
 *
 * STORED RATHER THAN READ OFF `holdings` because a holding is a snapshot: a
 * coin sold in full has no row left, and its class is a history the remaining
 * trades cannot give back.
 */
export interface SecurityLabels {
  /** Every label this reader has. */
  list(): Promise<SecurityLabel[]>;

  /**
   * File what this reader's import says, replacing their earlier name.
   *
   * THE CLASS IS COALESCED, INCOMING OVER STORED, which is the rule the shared
   * row used to have and is right here: the trade-history pass carries no
   * class, and its null must not erase the class this reader's own holding
   * once gave. Only this reader's own writes reach the row, so a later class
   * is their own later import, not somebody else's.
   */
  record(label: { securityId: string; name: string; assetClass: string | null }): Promise<void>;
}
