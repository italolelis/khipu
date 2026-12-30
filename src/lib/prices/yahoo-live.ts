import { convert, type FxRates } from "@/lib/money/currency";
import { CRYPTO_ASSET_CLASS, isCostUnknown } from "@/lib/portfolio";
import type { RangeKey } from "@/lib/time-range";
import { coinOf, coinPoints, krakenPair, type CoinAnswer } from "./kraken-live";
import { normaliseCurrency } from "./yahoo";

/* ---------------------------------------------------------------------------
   Today's prices for the securities held, from Yahoo's spark endpoint, and for
   the coins held, from the bars `kraken-live.ts` reads. Read and valued here;
   no network in this file.

   BOTH ARE ONE ANSWER. Coins used to be left out and streamed by the browser,
   so no caller without a browser could see them. They are priced here the way
   securities are: one line per key, the same exclusions in the same words, and
   in the reporting currency only, from a pair quoted in it.

   NOT THE DAILY CLOSES, AND IT DOES NOT REPLACE THEM. Returns, drawdown and the
   portfolio's total are built from stored closes, back to first purchase; this
   is the session in progress, for a reader watching it, and nothing here is
   written back. The Today reading says the total above it uses the last close.

   SPARK, BECAUSE IT IS ONE REQUEST FOR TWENTY SYMBOLS. The chart endpoint is
   one per symbol, and a thirty-second poll over a hundred instruments would be
   two hundred requests a minute against an unofficial, throttled endpoint. Spark
   answers for at most twenty — measured: twenty-five is "Number of symbols
   needs to be less than or equal to 20", not a partial answer — so the symbols
   are chunked.

   SPARK CARRIES NO CURRENCY. Its body is timestamps and closes. So the currency
   is the SECURITY's — stored at resolution, from the listing the daily provider
   chose — and every price is normalised through the same function `yahoo.ts`
   uses, because a London listing's 4217 is £42.17 and a bare number invites a
   100× error. Currency travels with every price, here as everywhere.

   EACH POINT IS CONVERTED AT ITS OWN DATE. A week's line, or a year's, in
   dollars converted at today's rate reads that much currency movement as
   performance — the rule AGENTS.md states for the daily series, applied to the
   intraday one and to the long ranges alike.

   THE `dataGranularity` FIELD LIES AND THE DATA DOES NOT. Spark reports 300 for
   every request; the actual step between timestamps is the interval asked for.
   Measured on 2026-10-04: `range=5d&interval=60m` steps an hour, labelled 300.
   Nothing here reads the label.
--------------------------------------------------------------------------- */

/**
 * What Yahoo is asked for, per shared range key. A Day is a trading session,
 * not twenty-four hours: an exchange is open for eight and a half, and a
 * 24-hour window would be two thirds a flat line. A Week is five sessions.
 * The labels live in `time-range.ts`, so none is written here.
 *
 * The strings are Yahoo's own vocabulary. Thirty-minute bars reach back sixty
 * days at most, which is why a Month steps hourly and a Year steps daily.
 */
export const STOCK_RANGES: Record<RangeKey, { range: string; interval: string }> = {
  day: { range: "1d", interval: "5m" },
  week: { range: "5d", interval: "30m" },
  month: { range: "1mo", interval: "60m" },
  year: { range: "1y", interval: "1d" },
};

/**
 * The range a request asked for, or null when it is not one of ours.
 *
 * AN OWN-KEY CHECK, NOT `in`. `"toString" in STOCK_RANGES` is true, and such a
 * key reaches Yahoo as `range=undefined` and comes back as a 502 that reads as
 * the feed being down. A missing value is the default, a Day.
 */
export function parseStockRange(raw: string | null): RangeKey | null {
  if (raw === null) return "day";
  return Object.hasOwn(STOCK_RANGES, raw) ? (raw as RangeKey) : null;
}

/** Measured: the endpoint refuses more than this many symbols in one call. */
export const SPARK_MAX = 20;

const SPARK = "https://query1.finance.yahoo.com/v8/finance/spark";

export function chunkSymbols(symbols: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < symbols.length; i += SPARK_MAX) out.push(symbols.slice(i, i + SPARK_MAX));
  return out;
}

export function sparkUrl(symbols: string[], range: RangeKey): string {
  const r = STOCK_RANGES[range];
  return `${SPARK}?symbols=${encodeURIComponent(symbols.join(","))}&range=${r.range}&interval=${r.interval}`;
}

/** One symbol's session, in the symbol's own quote — before any normalisation. */
export type SparkSeries = {
  points: Array<{ t: string; close: number }>;
  /** The close before the range began. What "today's change" is measured from. */
  previousClose?: number;
  /**
   * The listing's current regular session, as the feed states it. Whether a
   * market is open is the EXCHANGE's answer: guessing it from how old the
   * newest bar is mislabels a delayed feed on an open market as closed.
   */
  session?: { start: string; end: string };
};

/**
 * Spark bodies to series, by symbol.
 *
 * NULL CLOSES ARE GAPS. Yahoo pads its arrays with null for an interval with
 * no trade; a zero there would be a position briefly worth nothing.
 */
export function parseSpark(body: unknown): Record<string, SparkSeries> {
  const out: Record<string, SparkSeries> = {};
  if (!body || typeof body !== "object") return out;
  for (const [symbol, raw] of Object.entries(body as Record<string, unknown>)) {
    const r = raw as {
      timestamp?: unknown; close?: unknown; previousClose?: unknown; chartPreviousClose?: unknown;
      start?: unknown; end?: unknown;
    };
    const ts = Array.isArray(r?.timestamp) ? r.timestamp : [];
    const cs = Array.isArray(r?.close) ? r.close : [];
    const points: SparkSeries["points"] = [];
    ts.forEach((t, i) => {
      const close = cs[i];
      if (typeof t !== "number" || typeof close !== "number" || !Number.isFinite(close)) return;
      points.push({ t: new Date(t * 1000).toISOString(), close });
    });
    /* `chartPreviousClose` is the close before the RANGE; `previousClose` the
       one before today. On a Day they agree; on a longer range the range's is
       the base. */
    const prev = Number(r?.chartPreviousClose ?? r?.previousClose);
    const start = Number(r?.start), end = Number(r?.end);
    out[symbol] = {
      points,
      previousClose: Number.isFinite(prev) && prev > 0 ? prev : undefined,
      session: Number.isFinite(start) && Number.isFinite(end) && end > start
        ? { start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString() }
        : undefined,
    };
  }
  return out;
}

/**
 * A long range's series, ended at the live price while the market is open.
 *
 * WHY. Spark's `5d`, `1mo` and `1y` answers are bars of their own interval, and
 * the newest one is only as fresh as the bar is wide: a Year's last point is a
 * daily bar that may carry yesterday's close, so Week, Month and Year would end
 * somewhere Day, a few clicks away, does not. The Day answer's newest point is
 * the live price, and a line that ends at two prices is a figure the reader
 * cannot reconcile.
 *
 * REPLACE OR APPEND, BY SESSION. If the long series' last bar already belongs to
 * the session Day is reading, the live point supersedes it, because two points
 * for one session would draw a spike that no market made. Otherwise the long
 * series ended in an earlier session and the live point is the new last one.
 * "The same session" is the Day answer's own window when it states one: an
 * ASX daily bar stamped at its 10:00 local open falls on the PREVIOUS UTC date,
 * so comparing calendar dates would append where it should replace. The UTC
 * date is only the fallback for a feed that stated no session.
 *
 * CLOSED, OR NOTHING NEWER, IS THE LONG SERIES ITSELF. When the market is shut
 * the last close is the live price. A Day point no newer than the long series'
 * last is the long series already at the tail. A long series with no points has
 * nothing to extend, and a lone live point would be a line of one.
 *
 * Pure, and the inputs are never mutated: the long answer is a cache entry.
 */
export function withLiveTail(long: SparkSeries, day: SparkSeries, open: boolean): SparkSeries {
  if (!open) return long;
  const tail = day.points.at(-1);
  const last = long.points.at(-1);
  if (!tail || !last) return long;
  if (!(Date.parse(tail.t) > Date.parse(last.t))) return long;

  const s = day.session;
  const sameSession = s
    ? Date.parse(last.t) >= Date.parse(s.start) && Date.parse(last.t) <= Date.parse(s.end)
    : last.t.slice(0, 10) === tail.t.slice(0, 10);
  return { ...long, points: [...(sameSession ? long.points.slice(0, -1) : long.points), tail] };
}

/**
 * Week, Month and Year, each symbol ended at its live price; a Day untouched.
 *
 * OPEN IS EACH SYMBOL'S OWN, FROM ITS DAY SESSION. A long answer's `session` is
 * the range's first session (null on a Year), and one exchange being open says
 * nothing of another, so the market state is read per symbol from the Day answer
 * against `now`. `loadDay` is called once, and never for a Day, which already is
 * the live answer.
 *
 * A LIVE TAIL IS AN IMPROVEMENT, NOT A DEPENDENCY. If the Day call fails, the
 * long range is the answer; failing the reader's Year because a second request
 * stumbled would turn a correct chart into a 502 about a price it did not need.
 */
export async function tailLong(
  range: RangeKey,
  spark: Record<string, SparkSeries>,
  loadDay: () => Promise<Record<string, SparkSeries>>,
  now: number,
): Promise<Record<string, SparkSeries>> {
  if (range === "day") return spark;
  let day: Record<string, SparkSeries>;
  try {
    day = await loadDay();
  } catch {
    return spark;
  }
  const out: Record<string, SparkSeries> = {};
  for (const [symbol, long] of Object.entries(spark)) {
    const d = day[symbol];
    const s = d?.session;
    const open = !!s && Date.parse(s.start) <= now && now < Date.parse(s.end);
    out[symbol] = d ? withLiveTail(long, d, open) : long;
  }
  return out;
}

/** What the route knows about a held position, before pricing. */
export type LiveHolding = {
  /** The security key — `securityKeyFor` — so two brokers' rows of one fund group. */
  key: string;
  name: string;
  /** Null when this account records no share count. */
  quantity: number | null;
  cost: number;
  /** Valued by hand. A manual figure outranks a feed, so it is not made live. */
  manual: boolean;
  assetClass: string | null;
};

/** The resolved listing behind a key. */
export type LiveSecurity = {
  key: string; name: string; symbol: string;
  /**
   * The symbol's RAW quote currency, as the provider states it — `GBp`, not
   * GBP. Null when the provider could not be asked, which is its own reason.
   */
  currency: string | null;
  /** The newest STORED close, in major units, for the conflict check. */
  stored?: number;
};

/**
 * How far the live newest close may sit from the stored close before the two
 * are a conflict rather than a market. The stored close is days old at most,
 * so a few per cent; a minor-unit listing read in major units is a hundredfold.
 */
const DISAGREE = 1.5;

/** One security, priced through the session, in its own currency AND the reporting one. */
export type LivePosition = {
  /** A coin: no session, and no price before its own first point. */
  coin?: true;
  key: string;
  name: string;
  symbol: string;
  /** Normalised — GBP, never GBp. */
  currency: string;
  quantity: number;
  cost: number;
  /**
   * Some account holds shares of it at no recorded cost (`isCostUnknown`), so
   * `cost` is part of what was paid and no gain may be measured against it. Said
   * here because the sum over accounts hides it. NOT ON THE API WIRE.
   */
  costUnknown?: true;
  /** `price` in `currency`; `value` is the whole holding, in the reporting currency. */
  points: Array<{ t: string; price: number; value: number }>;
  /** The previous close, priced the same two ways. */
  previous?: { price: number; value: number };
  /** The listing's regular session, when the feed stated one. */
  session?: { start: string; end: string };
};

export type Live = {
  holdings: LivePosition[];
  /** Named, with the condition that keeps each one from being live. */
  excluded: Array<{ key: string; name: string; reason: string }>;
  /** Distinct coins held, priced or not. */
  coins: number;
};

/** What a caller of the live prices gets: the positions, and their total as one line. */
export type LiveAnswer = Live & {
  range: RangeKey;
  reporting: string;
  fetchedAt: string;
  total: ReturnType<typeof sumLive>;
};

/** The coins' answers for one range, all read at one instant. */
export type CoinFeed = {
  range: RangeKey;
  asOf: string;
  /** By pair. A pair with no answer is a feed that did not give one. */
  answers: Record<string, CoinAnswer>;
  /** The newest STORED close by security key, for the conflict check. */
  closes?: Record<string, { close: number; currency: string; date: string }>;
};

/**
 * The same for a coin, and wider: a coin moves more in the days since its
 * stored close than a fund does. What this is for is two venues listing
 * different coins under one ticker, which is silent and rarely within 3x.
 */
const COIN_DISAGREE = 3;

const MANUAL = "valued by hand — a manual figure outranks a feed";
const NO_SHARES = "no share count recorded";
const NO_COIN_QUANTITY = "no quantity recorded";
const FEED_DOWN = "the price feed did not answer";

/** A coin by its asset class; the key only supplies the ticker to ask for. */
const tickerOf = (h: LiveHolding) => (h.assetClass === CRYPTO_ASSET_CLASS ? coinOf(h.key) : null);

/** The pairs a live answer needs: every coin that could be priced at all. */
export function coinPairs(holdings: LiveHolding[], reporting: string): string[] {
  const pairs = [...byKey(holdings.filter((h) => tickerOf(h)))].flatMap(([, hs]) =>
    hs.some((h) => h.manual) || !((quantityOf(hs) ?? 0) > 0) ? [] : [krakenPair(tickerOf(hs[0]!)!, reporting)]);
  return [...new Set(pairs)];
}

/* ONE LINE PER KEY. A Holding is per account, so a fund at two brokers is two
   rows — the duplicate every other per-coin and per-fund view here has already
   had to collapse. */
function byKey(holdings: LiveHolding[]): Map<string, LiveHolding[]> {
  const groups = new Map<string, LiveHolding[]>();
  for (const h of holdings) groups.set(h.key, [...(groups.get(h.key) ?? []), h]);
  return groups;
}

/* ONE UNKNOWN MAKES THE SUM UNKNOWN. Counting it as zero priced part of a
   holding against the whole of its cost. */
const quantityOf = (hs: LiveHolding[]): number | null =>
  hs.reduce<number | null>((s, h) => (s === null || h.quantity === null ? null : s + h.quantity), 0);

/**
 * Price every held security through the session, and say what could not be.
 *
 * Pure: holdings, listings, the parsed spark and the rate table in; valued
 * series out. The route does the fetching and nothing else.
 */
export function buildLive(input: {
  reporting: string;
  /** `YYYY-MM-DD`. The date the previous close is converted at. */
  today: string;
  rates: FxRates;
  holdings: LiveHolding[];
  securities: LiveSecurity[];
  /** Null when the securities feed did not answer. */
  spark: Record<string, SparkSeries> | null;
  coinFeed?: CoinFeed;
}): Live {
  const listing = new Map(input.securities.map((s) => [s.key, s]));
  const excluded: Live["excluded"] = [];
  const coins = new Set(input.holdings.filter((h) => h.assetClass === CRYPTO_ASSET_CLASS).map((h) => h.key)).size;

  const holdings: LivePosition[] = [];
  for (const [key, hs] of byKey(input.holdings)) {
    const name = hs[0]!.name;
    const exclude = (reason: string) => excluded.push({ key, name, reason });
    if (hs.some((h) => h.manual)) { exclude(MANUAL); continue; }
    const quantity = quantityOf(hs);
    const ticker = tickerOf(hs[0]!);
    if (quantity === null || !(quantity > 0)) { exclude(ticker ? NO_COIN_QUANTITY : NO_SHARES); continue; }

    const cost = hs.reduce((s, h) => s + h.cost, 0);
    const unknown = hs.some((h) => isCostUnknown({ shares: h.quantity, costBasis: h.cost, value: h.cost }))
      ? { costUnknown: true as const } : {};
    if (ticker) {
      const priced = priceCoin(input, krakenPair(ticker, input.reporting), key, quantity);
      if (typeof priced === "string") exclude(priced);
      else holdings.push({ coin: true, key, name, currency: input.reporting, quantity, cost, ...unknown, ...priced });
      continue;
    }

    const sec = listing.get(key);
    if (!sec) { exclude("no listing to price it against"); continue; }
    /* THE FEED FIRST: with it down, a currency that was never read is the same
       outage, not a fact about the listing. */
    if (!input.spark) { exclude(FEED_DOWN); continue; }
    if (!sec.currency) { exclude("its quote currency could not be read"); continue; }
    const quote = sec.currency;
    const series = input.spark[sec.symbol];
    if (!series || (!series.points.length && series.previousClose === undefined)) {
      exclude("the feed returned nothing for it");
      continue;
    }

    const currency = normaliseCurrency(1, quote).currency;
    const price = (raw: number) => normaliseCurrency(raw, quote).price;
    const value = (p: number, date: string) => convert(quantity * p, currency, input.reporting, date, input.rates);

    const points: LivePosition["points"] = [];
    let unconvertible = false;
    for (const pt of series.points) {
      const p = price(pt.close);
      const v = value(p, pt.t.slice(0, 10));
      if (v == null) { unconvertible = true; break; }
      points.push({ t: pt.t, price: p, value: v });
    }
    /* TWO SOURCES FOR ONE PRICE, CHECKED AGAINST EACH OTHER. The stored close
       came through the daily provider's own normalisation; if the live one is a
       different magnitude, one of them is wrong — most often a pence listing
       read as pounds — and picking either would hide it.

       THE NEWEST CLOSE, NOT THE RANGE'S BASE. The stored close is the latest
       one, so the feed's latest is what it must agree with. A Year's
       `previousClose` is the close a year ago: a holding that rose 60% since
       then sat 1.6 from the stored close and was dropped as a unit mismatch,
       which is a real mover leaving the total. A hundredfold error is a
       hundredfold at any point of the line, so the newest one is enough. With
       no point yet (a market not open), the previous close is the latest. */
    const latest = series.points.at(-1)?.close ?? series.previousClose;
    if (sec.stored && latest !== undefined) {
      const ratio = price(latest) / sec.stored;
      if (ratio > DISAGREE || ratio < 1 / DISAGREE) {
        exclude(disagreement(price(latest), currency, sec.stored));
        continue;
      }
    }

    let previous: LivePosition["previous"];
    if (!unconvertible && series.previousClose !== undefined) {
      /* AT THE CLOSE'S OWN DATE, the day before the range's first session —
         `rateOn` walks back over a weekend to the last published rate. */
      const p = price(series.previousClose);
      const v = value(p, dayBefore(points[0]?.t.slice(0, 10) ?? input.today));
      if (v == null) unconvertible = true;
      else previous = { price: p, value: v };
    }
    if (unconvertible) { exclude(`no exchange rate for ${currency}`); continue; }

    holdings.push({
      key, name: sec.name || name, symbol: sec.symbol, currency, quantity, cost, ...unknown, points, previous,
      session: series.session,
    });
  }

  return { holdings, excluded, coins };
}

const disagreement = (live: number, currency: string, stored: number) =>
  `the live price, ${quoted(live)} ${currency}, disagrees with the stored close, ${quoted(stored)}`;

/** Cents, except below one: a coin at a fraction of a cent would read "0.00 disagrees with 0.00". */
const quoted = (n: number) => (n >= 1 ? n.toFixed(2) : n.toLocaleString("en", { maximumSignificantDigits: 3, useGrouping: false }));

/** One coin's line, or the reason there is none. No rate is applied: the pair is quoted in the reporting currency. */
function priceCoin(
  input: { reporting: string; rates: FxRates; coinFeed?: CoinFeed }, pair: string, key: string, quantity: number,
): Pick<LivePosition, "symbol" | "points" | "previous"> | string {
  const feed = input.coinFeed;
  const answer = feed?.answers[pair];
  if (!feed || !answer || "down" in answer) return FEED_DOWN;
  if ("refused" in answer) return answer.refused;
  const { points, previous } = coinPoints(answer.bars, feed.range, feed.asOf);
  const latest = points.at(-1);
  if (!latest) return "the feed returned nothing for it";

  /* THE STORED CLOSE IS CONVERTED AT ITS OWN DATE. With no close, or no rate
     for it, there is nothing to check against. */
  const close = feed.closes?.[key];
  const stored = close && convert(close.close, close.currency, input.reporting, close.date, input.rates);
  if (stored) {
    const ratio = latest.price / stored;
    if (ratio > COIN_DISAGREE || ratio < 1 / COIN_DISAGREE) {
      return disagreement(latest.price, input.reporting, stored);
    }
  }
  return {
    symbol: pair,
    points: points.map((p) => ({ ...p, value: quantity * p.price })),
    previous: previous === undefined ? undefined : { price: previous, value: quantity * previous },
  };
}

/**
 * The whole priced holding as one line.
 *
 * EVERY POSITION IS IN EVERY POINT. Before a security's first trade in the
 * range it is worth its previous close; between trades, its last one. A total
 * that began when every line had a point would lose the European morning to a
 * US listing that opens at 15:30, and one that left the US listing out until
 * then would jump by its whole value at the open — a move no market made.
 *
 * NOT FOR A COIN. Its `previous` is the price where its own range began, which
 * is later than a Friday session drawn beside it on a Sunday, so no instant
 * before a coin's first point is totalled at all.
 *
 * AND NOT BEFORE THE FIRST TRADE WHEN COINS ARE IN THE SUM. A coin's last 24
 * hours reach back into yesterday, where a security would be carried at a
 * `previous` close that had not been struck yet. So nothing is totalled before
 * the earliest point of any security, and with no security traded in the range,
 * only the newest instant.
 *
 * `previous` is the sum of previous closes: what the change is measured from,
 * rather than the first point drawn, so "today" means since yesterday's close.
 * Absent when any position has no previous close, because then the sum would
 * be part of the holding presented as all of it.
 */
export function sumLive(positions: LivePosition[]): {
  points: Array<{ t: string; value: number }>;
  previous?: number;
} {
  const times = [...new Set(positions.flatMap((p) => p.points.map((x) => x.t)))].sort();
  const at = positions.map((p) => new Map(p.points.map((x) => [x.t, x.value])));
  const carried = positions.map((p) => (p.coin ? undefined : p.previous?.value));

  const stocks = positions.filter((p) => !p.coin);
  const from = stocks.length && stocks.length < positions.length
    ? stocks.flatMap((p) => p.points.map((x) => x.t)).sort()[0] ?? times.at(-1)
    : undefined;

  const points: Array<{ t: string; value: number }> = [];
  for (const t of times) {
    let total = 0, complete = true;
    positions.forEach((_, i) => {
      const v = at[i]!.get(t);
      if (v !== undefined) carried[i] = v;
      if (carried[i] === undefined) complete = false;
      else total += carried[i]!;
    });
    if (complete && !(from !== undefined && t < from)) points.push({ t, value: total });
  }

  const previous = positions.every((p) => p.previous)
    ? positions.reduce((s, p) => s + p.previous!.value, 0)
    : undefined;
  return { points, previous };
}

/** How far a value moved over the range, in the reporting currency, or the condition that stops it. */
export type RangeChange = { amount: number; pct: number } | { withheld: string };

const moved = (now: number, from: number): RangeChange =>
  from > 0 ? { amount: now - from, pct: (now / from - 1) * 100 } : { withheld: "its value where the range began is zero" };

/**
 * One position's change over the range.
 *
 * IN THE REPORTING CURRENCY, both the amount and the percentage, so the two
 * agree with each other and the positions' amounts add up to the total's. For a
 * security quoted elsewhere that includes what the currency did.
 *
 * ONE FUNCTION FOR THE API AND THE WEB, so a phone and a browser cannot show two
 * changes for one position.
 */
export function positionChange(p: LivePosition): RangeChange {
  if (!p.previous) {
    return { withheld: p.coin ? "the feed gave no opening price for this coin" : "the feed gave no previous close for this listing" };
  }
  const last = p.points.at(-1);
  if (!last) return { withheld: "it has not traded in this range yet" };
  return moved(last.value, p.previous.value);
}

/* Said by `totalChange`, `effectiveTotal` and the API's totals alike. */
export const NO_COMMON_INSTANT = "no instant has a price for every position that is priced live";
export const NO_PREVIOUS = "a total previous close needs one for every position priced live, and at least one has none";

/** The total's change, over everything that was priced. */
export function totalChange(total: ReturnType<typeof sumLive>): RangeChange {
  const last = total.points.at(-1);
  if (!last) return { withheld: NO_COMMON_INSTANT };
  if (total.previous === undefined) {
    return { withheld: "it needs a previous close for every position priced live, and at least one has none" };
  }
  return moved(last.value, total.previous);
}

/** A figure, or the condition that stops it. */
type Stated = number | { withheld: string };

const NONE_LIVE = "no position in the portfolio is priced live, so there is no previous close to measure from";
const START_UNKNOWN = "some positions are not priced live, and their value at the start of this range is not known";

/**
 * The whole portfolio: what is priced live, plus `rest`, the stored value of each
 * position that is not. Their sum is in every point and in `previous`, so over a
 * Day a position without a live price moves by nothing and the change stays the
 * live positions' own, measured against the whole.
 *
 * ONLY OVER A DAY. "It did not move today" can be defended; "it was worth the
 * same a week, a month or a year ago" cannot, and adding today's value to those
 * points draws a flat past nobody observed. So beyond a Day, one position not
 * priced live withholds the previous close, the change and the line. Its
 * PRESENCE decides, not the sum, which can be zero.
 *
 * WITH NOTHING LIVE THERE IS NO DAY TO MEASURE. `sumLive` of no positions has a
 * previous of 0, which would state a change of nothing as a fact about a market.
 */
export function effectiveTotal(live: LivePosition[], rest: number[], range: RangeKey): {
  points: Array<{ t: string; value: number }>;
  value: Stated;
  previous: Stated;
  change: RangeChange;
} {
  const stored = rest.reduce((s, v) => s + v, 0);
  if (!live.length) {
    const none = { withheld: NONE_LIVE };
    return { points: [], value: stored, previous: none, change: none };
  }
  const sum = sumLive(live);
  const points = sum.points.map((p) => ({ t: p.t, value: p.value + stored }));
  const previous = sum.previous === undefined ? undefined : sum.previous + stored;
  const value = points.at(-1)?.value ?? { withheld: NO_COMMON_INSTANT };
  if (range !== "day" && rest.length) {
    const unknown = { withheld: START_UNKNOWN };
    return { points: [], value, previous: unknown, change: unknown };
  }
  return {
    points,
    value,
    previous: previous ?? { withheld: NO_PREVIOUS },
    change: totalChange({ points, previous }),
  };
}

const dayBefore = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * Whether any held listing's regular session is running at `now`, and if none
 * is, when the last one ended or the next one starts — the exchanges' own
 * answer, from the feed.
 */
export function marketState(positions: LivePosition[], now: number):
  { open: boolean; opensAt?: string; closedAt?: string } {
  const sessions = positions.flatMap((p) => (p.session ? [p.session] : []));
  if (sessions.some((s) => Date.parse(s.start) <= now && now < Date.parse(s.end))) return { open: true };
  const upcoming = sessions.map((s) => s.start).filter((t) => Date.parse(t) > now).sort()[0];
  const ended = sessions.map((s) => s.end).filter((t) => Date.parse(t) <= now).sort().at(-1);
  return { open: false, opensAt: upcoming, closedAt: ended };
}

/**
 * The market's state for the range that was asked, or null when that range
 * cannot say.
 *
 * ONLY A DAY ANSWER DECIDES IT. Spark's `start`/`end` on a Week or a Month is
 * the range's FIRST session, days or weeks ago, and null on a Year; read
 * against `now` it says "markets closed" about a session nobody is asking
 * about, or "open" about none. Null is "this range does not know", and the
 * reader sees the time of the latest trade instead.
 */
export function marketFor(range: RangeKey, positions: LivePosition[], now: number):
  ReturnType<typeof marketState> | null {
  return range === "day" ? marketState(positions, now) : null;
}

/**
 * What the badge over securities and coins together may claim.
 *
 * THE BADGE IS ABOUT EXCHANGES. A coin has no session, so it neither opens a
 * closed market nor is closed by one, and its last point is the time it was
 * READ: the latest trade and the closing time come from securities only. Coins
 * alone are always open.
 */
export function marketBadge(range: RangeKey, positions: LivePosition[], now: number): {
  state: "open" | "closed" | "settled";
  coins: "none" | "some" | "all";
  tradedAt?: string;
  readAt?: string;
  opensAt?: string;
  closedAt?: string;
} {
  const newest = (coin: boolean) => positions
    .flatMap((p) => (!!p.coin === coin ? p.points.map((x) => x.t).slice(-1) : [])).sort().at(-1);
  const count = positions.filter((p) => p.coin).length;
  const coins = !count ? "none" : count === positions.length ? "all" : "some";
  const times = { coins, tradedAt: newest(false), readAt: newest(true) } as const;
  const market = marketFor(range, positions, now);
  if (!market) return { state: "settled", ...times };
  if (coins === "all") return { state: "open", ...times };
  return { state: market.open ? "open" : "closed", opensAt: market.opensAt, closedAt: market.closedAt, ...times };
}
