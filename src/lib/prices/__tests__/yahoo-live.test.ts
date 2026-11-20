import assert from "node:assert/strict";
import { test } from "node:test";
import { fxRatesFrom } from "@/lib/money/currency";
import { RANGE_KEYS, type RangeKey } from "@/lib/time-range";
import {
  buildLive, chunkSymbols, marketFor, marketState, parseSpark, parseStockRange, sparkUrl, STOCK_RANGES, sumLive, tailLong, withLiveTail,
  type LiveHolding, type LiveSecurity, type SparkSeries,
} from "../yahoo-live";

/* ---------------------------------------------------------------------------
   Today's prices for the securities held, apart from the network.

   The spark body below is CAPTURED, trimmed — `/v8/finance/spark` on
   2026-10-04. Every way this goes wrong is a believable figure: pence read as
   pounds, a dollar summed with a euro, a portfolio that drops a position for
   the hours before its market opened.
--------------------------------------------------------------------------- */

const T0 = 1790924400;   // 2026-10-02 07:00 UTC, Xetra's open
const spark = (symbol: string, closes: Array<number | null>, previousClose: number, step = 300) => ({
  [symbol]: {
    symbol, previousClose, chartPreviousClose: previousClose, dataGranularity: 300,
    timestamp: closes.map((_, i) => T0 + i * step), close: closes,
  },
});

const sec = (over: Omit<Partial<LiveSecurity>, "currency"> & { symbol: string; currency?: string | null }): LiveSecurity =>
  ({ key: over.symbol, name: over.symbol, currency: "EUR", ...over });
const held = (over: Partial<LiveHolding> & { key: string }): LiveHolding =>
  ({ name: over.key, quantity: 1, cost: 100, manual: false, assetClass: null, ...over });

const RATES = fxRatesFrom([
  { quote: "USD", date: "2026-09-30", rate: 1.10 },
  { quote: "GBP", date: "2026-09-30", rate: 0.80 },
  { quote: "USD", date: "2026-10-01", rate: 1.10 },
  { quote: "USD", date: "2026-10-02", rate: 1.25 },
  { quote: "GBP", date: "2026-10-02", rate: 0.80 },
]);

test("spark is asked for at most twenty symbols a call — the endpoint refuses more", () => {
  /* Measured: 25 symbols is "Number of symbols needs to be less than or equal
     to 20", not a partial answer. */
  const chunks = chunkSymbols(Array.from({ length: 45 }, (_, i) => `S${i}`));
  assert.deepEqual(chunks.map((c) => c.length), [20, 20, 5]);
});

test("each range asks for its own interval", () => {
  const expected: Record<RangeKey, [string, string]> = {
    day: ["1d", "5m"], week: ["5d", "30m"], month: ["1mo", "60m"], year: ["1y", "1d"],
  };
  for (const key of RANGE_KEYS) {
    const u = new URL(sparkUrl(["VWCE.DE", "AAPL"], key));
    assert.equal(u.searchParams.get("symbols"), "VWCE.DE,AAPL");
    assert.equal(u.searchParams.get("range"), expected[key][0], key);
    assert.equal(u.searchParams.get("interval"), expected[key][1], key);
  }
  assert.deepEqual(Object.keys(STOCK_RANGES), [...RANGE_KEYS]);
});

test("the range a request names is one of the four keys, a Day when it names none, else refused", () => {
  /* Own-key check: `toString`, `constructor` and `__proto__` are all `in` an
     object literal and would reach Yahoo as `range=undefined`. */
  for (const key of RANGE_KEYS) assert.equal(parseStockRange(key), key);
  assert.equal(parseStockRange(null), "day");
  for (const bad of ["1d", "5d", "1w", "toString", "constructor", "__proto__", "hasOwnProperty", "Week", "", " week"]) {
    assert.equal(parseStockRange(bad), null, JSON.stringify(bad));
  }
});

test("a spark body's null closes are gaps, not zeros", () => {
  /* Yahoo pads its arrays with null for an interval with no trade. A zero
     would be a position that briefly lost all its value. */
  const p = parseSpark(spark("VWCE.DE", [100, null, 101], 99));
  assert.deepEqual(p["VWCE.DE"]!.points.map((x) => x.close), [100, 101]);
  assert.equal(p["VWCE.DE"]!.previousClose, 99);
});

test("PENCE ARE DIVIDED: a GBp listing's 4217 is £42.17", () => {
  /* The trap the daily provider already names. Spark carries no currency at
     all, so the security's stored one is what decides, through the SAME
     normalisation `yahoo.ts` uses. */
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "TSTA.L", quantity: 10 })],
    securities: [sec({ symbol: "TSTA.L", currency: "GBp" })],
    spark: parseSpark(spark("TSTA.L", [4217], 3600)),
  });
  const h = live.holdings[0]!;
  assert.equal(h.currency, "GBP");
  assert.equal(h.points[0]!.price, 42.17);
  assert.ok(Math.abs(h.points[0]!.value - 10 * 42.17 / 0.80) < 1e-9);
});

test("each point is converted at ITS OWN DATE's rate, never today's", () => {
  /* AGENTS.md: FX at the date of the valuation. A Week's line at today's rate
     reads currency movement as investment performance. */
  const d1 = Date.UTC(2026, 9, 1, 14) / 1000, d2 = Date.UTC(2026, 9, 2, 14) / 1000;
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "AAPL", quantity: 1 })],
    securities: [sec({ symbol: "AAPL", currency: "USD" })],
    spark: parseSpark({ AAPL: { symbol: "AAPL", previousClose: 100, timestamp: [d1, d2], close: [110, 125] } }),
  });
  assert.deepEqual(live.holdings[0]!.points.map((p) => Math.round(p.value * 100) / 100), [100, 100]);
});

test("a Month's daily points are each converted at THEIR OWN date's rate across weeks", () => {
  /* A dollar line over several weeks with a moving rate. Converting every point
     at the last date's rate would show the euro's move as the holding's. */
  const rates = fxRatesFrom([
    { quote: "USD", date: "2026-09-07", rate: 1.00 },
    { quote: "USD", date: "2026-09-08", rate: 1.00 },
    { quote: "USD", date: "2026-09-15", rate: 1.10 },
    { quote: "USD", date: "2026-09-22", rate: 1.25 },
    { quote: "USD", date: "2026-10-01", rate: 1.50 },
  ]);
  const days = ["2026-09-08", "2026-09-15", "2026-09-22", "2026-10-01"];
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates,
    holdings: [held({ key: "AAPL", quantity: 2 })],
    securities: [sec({ symbol: "AAPL", currency: "USD" })],
    spark: parseSpark({
      AAPL: {
        symbol: "AAPL", chartPreviousClose: 100,
        timestamp: days.map((d) => Date.parse(`${d}T14:00:00Z`) / 1000),
        close: [100, 110, 125, 150],
      },
    }),
  });
  const r2 = (n: number) => Math.round(n * 100) / 100;
  assert.deepEqual(live.holdings[0]!.points.map((p) => r2(p.value)), [200, 200, 200, 200]);
  assert.equal(r2(live.holdings[0]!.previous!.value), 200, "the close before the range, at the day before the first point");
});

test("a currency with no rate is LEFT OUT and named, never summed as if it were euros", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "X", name: "Tokyo fund" })],
    securities: [sec({ symbol: "X", currency: "JPY" })],
    spark: parseSpark(spark("X", [1000], 990)),
  });
  assert.equal(live.holdings.length, 0);
  assert.deepEqual(live.excluded, [{ name: "Tokyo fund", reason: "no exchange rate for JPY" }]);
});

test("what cannot be live is named with its reason: a hand value, no listing, a coin", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [
      held({ key: "M", name: "Private fund", manual: true }),
      held({ key: "N", name: "Old fund" }),
      held({ key: "coin:BTC", name: "BTC", assetClass: "crypto" }),
    ],
    securities: [sec({ key: "M", symbol: "M" })],
    spark: parseSpark(spark("M", [1], 1)),
  });
  assert.equal(live.holdings.length, 0);
  assert.deepEqual(live.excluded.map((e) => e.reason), [
    "valued by hand — a manual figure outranks a feed",
    "no listing to price it against",
  ]);
  /* A coin is not excluded, it is ELSEWHERE: the Crypto reading streams it. */
  assert.equal(live.coins, 1);
});

test("one security at two brokers is one line with the whole quantity and cost", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "VWCE.DE", quantity: 2, cost: 200 }), held({ key: "VWCE.DE", quantity: 3, cost: 330 })],
    securities: [sec({ symbol: "VWCE.DE" })],
    spark: parseSpark(spark("VWCE.DE", [110], 100)),
  });
  assert.equal(live.holdings.length, 1);
  assert.equal(live.holdings[0]!.quantity, 5);
  assert.equal(live.holdings[0]!.cost, 530);
  assert.equal(live.holdings[0]!.points[0]!.value, 550);
});

test("the total carries each position at its PREVIOUS CLOSE until its market opens", () => {
  /* A US stock's first bar is 13:30 UTC. A total that started when every line
     had a point would lose the European morning; one that left the US stock out
     until then would jump by its whole value at the open — a move no market
     made. Before its first trade today, a security is worth what it closed at. */
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: fxRatesFrom([]),
    holdings: [held({ key: "EU", quantity: 1 }), held({ key: "US", quantity: 1 })],
    securities: [sec({ symbol: "EU" }), sec({ symbol: "US" })],
    spark: parseSpark({
      ...spark("EU", [100, 101, 102], 99),
      US: { symbol: "US", previousClose: 50, timestamp: [T0 + 600], close: [55] },
    }),
  });
  const total = sumLive(live.holdings);
  assert.deepEqual(total.points.map((p) => p.value), [150, 151, 157]);
  /* The change is from the previous closes, not from the first point drawn. */
  assert.equal(total.previous, 149);
});

test("a position whose market has not traded today stays at its previous close all line long", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: fxRatesFrom([]),
    holdings: [held({ key: "EU", quantity: 1 }), held({ key: "SHUT", quantity: 2 })],
    securities: [sec({ symbol: "EU" }), sec({ symbol: "SHUT" })],
    spark: parseSpark({ ...spark("EU", [100, 101], 99), SHUT: { symbol: "SHUT", previousClose: 10, timestamp: [], close: [] } }),
  });
  assert.deepEqual(sumLive(live.holdings).points.map((p) => p.value), [120, 121]);
});

test("a position with no price at all — no point and no previous close — is excluded, not zero", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: fxRatesFrom([]),
    holdings: [held({ key: "Q", name: "Quiet" })],
    securities: [sec({ symbol: "Q" })],
    spark: {},
  });
  assert.deepEqual(live.excluded, [{ name: "Quiet", reason: "the feed returned nothing for it" }]);
});

test("a live price that DISAGREES with the stored close is left out and the conflict named", () => {
  /* Two sources for one price that differ by a factor is a wrong input, most
     often a minor-unit listing read in major units. AGENTS.md: surface the
     conflict, do not resolve it silently — picking either hides it. */
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "TSTA.L", name: "Tech ETF" })],
    securities: [sec({ symbol: "TSTA.L", currency: "GBP", stored: 42.1 })],
    spark: parseSpark(spark("TSTA.L", [4217], 3600)),
  });
  assert.equal(live.holdings.length, 0);
  assert.equal(live.excluded[0]!.name, "Tech ETF");
  assert.match(live.excluded[0]!.reason, /disagrees with the stored close/);
});

test("an ordinary day's move is not a disagreement", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "VWCE.DE" })],
    securities: [sec({ symbol: "VWCE.DE", stored: 95 })],
    spark: parseSpark(spark("VWCE.DE", [101], 100)),
  });
  assert.equal(live.holdings.length, 1);
});

test("a position with no share count is EXCLUDED and named, never silently dropped from the total", () => {
  /* A total that leaves a position out with nothing to say so reads as the
     whole holding. A hand-valued one keeps its own, truer reason. */
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "A", name: "No shares", quantity: 0 }), held({ key: "B", name: "By hand", quantity: 0, manual: true })],
    securities: [sec({ key: "A", symbol: "A" }), sec({ key: "B", symbol: "B" })],
    spark: parseSpark({ ...spark("A", [1], 1), ...spark("B", [1], 1) }),
  });
  assert.deepEqual(live.excluded.map((e) => [e.name, e.reason]), [
    ["No shares", "no share count recorded"],
    ["By hand", "valued by hand — a manual figure outranks a feed"],
  ]);
});

test("a listing whose quote currency could not be read says THAT, not that it has no listing", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "A", name: "Fund" })],
    securities: [sec({ key: "A", symbol: "A", currency: null })],
    spark: parseSpark(spark("A", [1], 1)),
  });
  assert.deepEqual(live.excluded, [{ name: "Fund", reason: "its quote currency could not be read" }]);
});

test("the trading session is read from the feed, so open and closed are the exchange's answer", () => {
  /* Guessing "closed" from the age of the newest bar mislabels a delayed open
     market; the feed states each listing's session outright. */
  const p = parseSpark({ X: { symbol: "X", previousClose: 1, timestamp: [T0], close: [1], start: T0, end: T0 + 30600 } });
  assert.equal(p.X!.session?.start, new Date(T0 * 1000).toISOString());
  assert.equal(p.X!.session?.end, new Date((T0 + 30600) * 1000).toISOString());
});

test("the previous close is converted at the CLOSE's date, not the range's first day", () => {
  /* The close before a session belongs to the day before it. */
  const d2 = Date.UTC(2026, 9, 2, 14) / 1000;
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "AAPL" })],
    securities: [sec({ symbol: "AAPL", currency: "USD" })],
    spark: parseSpark({ AAPL: { symbol: "AAPL", previousClose: 110, timestamp: [d2], close: [125] } }),
  });
  assert.equal(Math.round(live.holdings[0]!.previous!.value * 100) / 100, 100, "110 USD at the 1 October rate of 1.10");
});

test("open means a held listing's session is running now; otherwise when it closed or opens", () => {
  const mk = (start: number, end: number) => ({ key: "k", name: "n", symbol: "s", currency: "EUR", quantity: 1, cost: 1,
    points: [], session: { start: new Date(start).toISOString(), end: new Date(end).toISOString() } });
  const day = Date.UTC(2026, 9, 2, 7), close = Date.UTC(2026, 9, 2, 15, 30);
  assert.deepEqual(marketState([mk(day, close)], Date.UTC(2026, 9, 2, 12)), { open: true });
  const after = marketState([mk(day, close)], Date.UTC(2026, 9, 2, 18));
  assert.equal(after.open, false);
  assert.equal(after.closedAt, new Date(close).toISOString());
  const before = marketState([mk(day, close)], Date.UTC(2026, 9, 2, 6));
  assert.equal(before.opensAt, new Date(day).toISOString());
});

/* ---------------------------------------------------------------------------
   The long ranges. A year's `chartPreviousClose` is the close a YEAR ago, so a
   magnitude check against it reads a holding that rose 60% as a unit mismatch.
--------------------------------------------------------------------------- */

const yearAnswer = (symbol: string, closes: number[], yearAgo: number) => {
  const end = Date.UTC(2026, 9, 2, 14) / 1000;
  return {
    [symbol]: {
      symbol, chartPreviousClose: yearAgo, previousClose: null,
      timestamp: closes.map((_, i) => end - (closes.length - 1 - i) * 86_400),
      close: closes,
    },
  };
};

test("a holding up 60% over a Year still counts: the check compares the NEWEST close, not the range's base", () => {
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "RALLY", name: "Rally fund" })],
    securities: [sec({ symbol: "RALLY", currency: "EUR", stored: 160 })],
    spark: parseSpark(yearAnswer("RALLY", [100, 130, 160], 100)),
  });
  assert.deepEqual(live.excluded, []);
  assert.equal(live.holdings.length, 1);
});

test("a x100 pence/pound mismatch is still excluded, on a Day and on a Year", () => {
  /* The provider stored GBP; the feed quotes 4217, which is pence. */
  for (const answer of [
    parseSpark(spark("TSTA.L", [4210, 4217], 3600)),
    parseSpark(yearAnswer("TSTA.L", [3000, 3400, 4217], 3000)),
  ]) {
    const live = buildLive({
      reporting: "EUR", today: "2026-10-02", rates: RATES,
      holdings: [held({ key: "TSTA.L", name: "UK fund" })],
      securities: [sec({ symbol: "TSTA.L", name: "UK fund", currency: "GBP", stored: 42.17 })],
      spark: answer,
    });
    assert.equal(live.holdings.length, 0);
    assert.equal(live.excluded.length, 1);
    assert.match(live.excluded[0]!.reason, /disagrees with the stored close/);
  }
});

test("only a Day answer decides the market state", () => {
  const day = Date.UTC(2026, 9, 2, 7), close = Date.UTC(2026, 9, 2, 15, 30);
  const mk = (start: number, end: number) => ({ key: "k", name: "n", symbol: "s", currency: "EUR", quantity: 1, cost: 1,
    points: [], session: { start: new Date(start).toISOString(), end: new Date(end).toISOString() } });
  const running = Date.UTC(2026, 9, 2, 12);
  assert.deepEqual(marketFor("day", [mk(day, close)], running), { open: true });
  for (const key of ["week", "month", "year"] as const) {
    assert.equal(marketFor(key, [mk(day, close)], running), null, `${key} with a session running`);
  }
  /* A Week answer's session is the range's FIRST session, ended days ago: it
     must not be read as "markets closed" now. */
  const weekAgo = Date.UTC(2026, 8, 28, 7), weekAgoEnd = Date.UTC(2026, 8, 28, 15, 30);
  assert.equal(marketFor("week", [mk(weekAgo, weekAgoEnd)], Date.UTC(2026, 9, 3, 12)), null);
  assert.equal(marketFor("day", [mk(weekAgo, weekAgoEnd)], Date.UTC(2026, 9, 3, 12))!.open, false);
});

/* ---------------------------------------------------------------------------
   The live tail. Day's newest point is the live price; a Year's newest bar is
   only as fresh as the bar is wide. Without the tail, Year ends at yesterday's
   close while Day, one click away, ends somewhere else.
--------------------------------------------------------------------------- */

const iso = (y: number, m: number, d: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min)).toISOString();
const series = (pts: Array<[string, number]>, session?: { start: string; end: string }): SparkSeries =>
  ({ points: pts.map(([t, close]) => ({ t, close })), previousClose: 100, session });
const SESSION_OCT_2 = { start: iso(2026, 10, 2, 13, 30), end: iso(2026, 10, 2, 20) };

test("an open market's live point REPLACES a long series' last bar when both are the same session", () => {
  const long = series([[iso(2026, 10, 1, 13, 30), 110], [iso(2026, 10, 2, 13, 30), 120]]);
  const day = series([[iso(2026, 10, 2, 13, 30), 119], [iso(2026, 10, 2, 15), 125]], SESSION_OCT_2);
  const out = withLiveTail(long, day, true);
  assert.deepEqual(out.points, [{ t: iso(2026, 10, 1, 13, 30), close: 110 }, { t: iso(2026, 10, 2, 15), close: 125 }]);
  assert.equal(out.previousClose, 100, "the rest of the answer is the long series' own");
});

test("an open market's live point is APPENDED when the long series ended in an earlier session", () => {
  const long = series([[iso(2026, 9, 30, 13, 30), 108], [iso(2026, 10, 1, 13, 30), 110]]);
  const day = series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2);
  assert.deepEqual(withLiveTail(long, day, true).points.map((p) => p.close), [108, 110, 125]);
});

test("the same session is the Day answer's window, so a bar stamped on the previous UTC date still REPLACES", () => {
  /* An ASX daily bar is stamped at its 10:00 local open, 23:00 UTC the evening
     before. A calendar-date comparison would append and draw two points for
     one session. */
  const session = { start: iso(2026, 10, 1, 23), end: iso(2026, 10, 2, 5) };
  const long = series([[iso(2026, 9, 30, 23), 50], [iso(2026, 10, 1, 23), 51]]);
  const day = series([[iso(2026, 10, 2, 2), 52]], session);
  assert.deepEqual(withLiveTail(long, day, true).points.map((p) => p.close), [50, 52]);
});

test("without a stated session, the same UTC date decides replace or append", () => {
  const long = series([[iso(2026, 10, 2, 0), 10]]);
  assert.deepEqual(withLiveTail(long, series([[iso(2026, 10, 2, 9), 11]]), true).points.map((p) => p.close), [11]);
  assert.deepEqual(withLiveTail(long, series([[iso(2026, 10, 3, 9), 11]]), true).points.map((p) => p.close), [10, 11]);
});

test("a closed market leaves the long series exactly as it was: the last close is the price", () => {
  const long = series([[iso(2026, 10, 1, 13, 30), 110]]);
  const day = series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2);
  assert.equal(withLiveTail(long, day, false), long);
});

test("a Day point no newer than the long series' last leaves it unchanged", () => {
  const long = series([[iso(2026, 10, 2, 15, 5), 126]]);
  for (const t of [iso(2026, 10, 2, 15), iso(2026, 10, 2, 15, 5)]) {
    assert.equal(withLiveTail(long, series([[t, 125]], SESSION_OCT_2), true), long, t);
  }
  assert.equal(withLiveTail(long, series([], SESSION_OCT_2), true), long, "no Day point at all");
});

test("a long series with no points is not given a lone live point", () => {
  const long = series([]);
  assert.equal(withLiveTail(long, series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2), true), long);
});

test("the tail never mutates the long series, which is a cache entry", () => {
  const long = series([[iso(2026, 10, 2, 13, 30), 120]]);
  const before = JSON.stringify(long);
  withLiveTail(long, series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2), true);
  assert.equal(JSON.stringify(long), before);
});

const NOW_OPEN = Date.UTC(2026, 9, 2, 15, 5);
const never = () => { throw new Error("loadDay must not be called"); };

test("tailLong: a failing Day call serves the long range untouched, and does not throw", async () => {
  const long = { AAPL: series([[iso(2026, 10, 1, 13, 30), 110]]) };
  const rejects = await tailLong("year", long, () => Promise.reject(new Error("spark 429")), NOW_OPEN);
  assert.equal(rejects, long);
  const throws = await tailLong("week", long, () => { throw new Error("sync"); }, NOW_OPEN);
  assert.equal(throws, long);
});

test("tailLong: a Day request never asks for a second answer", async () => {
  const long = { AAPL: series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2) };
  assert.equal(await tailLong("day", long, never as never, NOW_OPEN), long);
});

test("tailLong: whether a market is open is each symbol's own, from its Day session", async () => {
  const long = {
    OPEN: series([[iso(2026, 10, 1, 13, 30), 110]]),
    SHUT: series([[iso(2026, 10, 1, 7), 10]]),
    NODAY: series([[iso(2026, 10, 1, 7), 20]]),
  };
  const day = {
    OPEN: series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2),
    /* Closed at 15:00 UTC, before `now`: its newest point is newer than the long
       series' but the session is over, so the Year ends at the last close. */
    SHUT: series([[iso(2026, 10, 2, 15), 11]], { start: iso(2026, 10, 2, 7), end: iso(2026, 10, 2, 15) }),
  };
  const out = await tailLong("month", long, async () => day, NOW_OPEN);
  assert.deepEqual(out.OPEN!.points.map((p) => p.close), [110, 125]);
  assert.equal(out.SHUT, long.SHUT);
  assert.equal(out.NODAY, long.NODAY);
});

test("tailLong: an appended live point is converted at the TAIL's date, not the last bar's", async () => {
  /* RATES: USD 1.10 on 1 October, 1.25 on 2 October. 125 USD is 100 EUR on the
     2nd and 113.64 on the 1st. */
  const long = { AAPL: series([[iso(2026, 10, 1, 13, 30), 110]]) };
  const day = { AAPL: series([[iso(2026, 10, 2, 15), 125]], SESSION_OCT_2) };
  const tailed = await tailLong("year", long, async () => day, NOW_OPEN);
  const live = buildLive({
    reporting: "EUR", today: "2026-10-02", rates: RATES,
    holdings: [held({ key: "AAPL", quantity: 1 })],
    securities: [sec({ symbol: "AAPL", currency: "USD", stored: 125 })],
    spark: tailed,
  });
  const pts = live.holdings[0]!.points;
  assert.deepEqual(pts.map((p) => Math.round(p.value * 100) / 100), [100, 100]);
  assert.equal(pts.at(-1)!.price, 125, "the line ends at the price Day shows");
});
