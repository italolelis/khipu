import { RANGE_KEYS, type RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   Live coin prices from Kraken, read. No network in this file.

   TWO READERS OF IT NOW. The Server reads the REST bars (`coinAnswer`,
   `coinPoints`) so a coin has a price in the same answer as the securities,
   for every caller and not only a browser. The Crypto reading still streams in
   the browser, which is what the socket half below is for and what the
   argument further down is about.

   THE LIVE LAYER IS NOT THE PRICE PROVIDER, and the split is measured rather
   than preferred. Binance stays the provider of the DAILY CLOSES the totals,
   returns and drawdown are built from, because Kraken's REST OHLC is still
   hard-capped at 721 daily bars — fetched again on 2026-10-04, it began
   2024-10-13 whatever `since` said. Moving the history to Kraken would not
   produce a shorter chart, it would produce a time-weighted return measured
   from the wrong day. `binance.ts` records the original measurement.

   What Kraken does better is the recent past, in the browser, with no key: its
   REST OHLC answers a cross-origin request, and its v2 WebSocket streams the
   bar being formed. So this is one venue for one question — what is the coin
   doing NOW — and it never writes a price back.

   ONE SUBSCRIPTION, EVERY RANGE. Each range the reader can pick wants a
   different bar: a week of one-minute bars is ten thousand points, a day of
   fifteen-minute bars is ninety-six. Subscribing each range separately would
   multiply the traffic for one chart. Instead the socket streams ONE-MINUTE
   bars, and every range folds them into its own coarser bar — a minute is the
   largest unit that divides every interval. The REST seed fills each range's
   past at that range's own interval, inside the 720-bar cap.

   WHY THE FIGURES COME FROM THE BARS, NOT FROM THE TICKER CHANNEL. Kraken's
   ticker carries its own `last` and a rolling 24-hour `change_pct`. Using them
   would put a price and a change beside a line they were not computed from.
   One channel, and every figure is a reading of the line on screen.

   POSITIONAL ROWS, AGAIN. The REST row is `[time, open, high, low, close, vwap,
   volume, count]`, and index 1 and index 4 are both plausible prices for the
   bar — the trap `candleFromKline` already names for Binance. Pinned by a test.

   THE VENUE IS NEVER NAMED ON SCREEN. Which feed the app reads is the
   operator's decision, not the reader's concern, and every reason this file
   hands the view names a condition — no market in this currency, a connection
   down — that is just as actionable without it.
--------------------------------------------------------------------------- */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The shared ranges this feed can draw, each with the bar it is drawn in.
 * Keys, labels and order belong to `time-range.ts`; this holds no labels.
 *
 * Every interval is a whole number of the socket's one-minute bars, which is
 * what lets one subscription feed every range.
 */
export const RANGES: Record<RangeKey, { intervalMin: number; windowMs: number }> = {
  day: { intervalMin: 15, windowMs: 24 * HOUR },
  week: { intervalMin: 60, windowMs: 7 * 24 * HOUR },
  month: { intervalMin: 240, windowMs: 30 * 24 * HOUR },
  year: { intervalMin: 1440, windowMs: 365 * 24 * HOUR },
};

/** The range the table's sparkline and change column read. Fixed, so a column means one thing. */
export const TABLE_RANGE: RangeKey = "day";

/** The socket's bar. One minute divides every range's interval. */
export const TICK_INTERVAL_MIN = 1;

export const KRAKEN_WS = "wss://ws.kraken.com/v2";
export const KRAKEN_REST = "https://api.kraken.com/0/public";

/**
 * One bar, reduced to what the chart and its figures read.
 *
 * `t` is the bar's start, ISO. `through` is the start of the latest MINUTE that
 * has been folded into it — what decides whether an arriving tick is newer
 * news than the close already held, since a reconnect replays minutes the bar
 * has already seen.
 */
export type LiveBar = { t: string; open: number; close: number; through: string };

/** What the view knows about one coin's live market, per range. */
export type LiveCoin = {
  coin: string;
  pair: string;
  series: Record<RangeKey, LiveBar[]>;
  /**
   * The ranges whose seed has ANSWERED, bars or none. A range with no bars and
   * an answer has had no trades in its window; one with no answer is waiting.
   */
  seeded?: Partial<Record<RangeKey, true>>;
  /**
   * The ranges whose seed gave up. They are also `seeded`, so nothing waits
   * for them, but the bars the socket folded since the page opened are not the
   * range and must not be read as it.
   */
  gaveUp?: Partial<Record<RangeKey, true>>;
  /**
   * Why there is no line, when there is none. Set ONLY from something the feed
   * said — an unknown pair, an error body — so a reason on screen is the
   * venue's answer and not this file's guess.
   */
  refused?: string;
};

/** A one-minute bar off the socket, before any range has folded it. */
export type Tick = { t: string; open: number; close: number };

/**
 * The coin ticker behind a security id, or null when it is not a coin.
 *
 * `coin:BTC` is minted by the crypto import FROM the asset class, so reading the
 * ticker back out is reading the one thing the key was built to carry — the
 * import does the same. What this must NOT do is decide membership: that is
 * `inferAssetClass`, and an exchange-traded product with "Bitcoin" in its name
 * passes it with an ISIN for an id. It has no live pair, and null here is how
 * it is left without one rather than subscribed under a guessed ticker.
 */
export function coinOf(securityId?: string | null): string | null {
  if (!securityId?.startsWith("coin:")) return null;
  const coin = securityId.slice("coin:".length).trim().toUpperCase();
  return coin || null;
}

/**
 * The live pair for a coin, in the reporting currency and only that currency.
 *
 * NO FALLBACK TO A DOLLAR PAIR, unlike `pickPair`. The daily provider converts
 * a USDT close at the close's own date; a live price has no stored rate to be
 * converted at, and today's rate applied in a browser is exactly the
 * "FX at the date of the valuation" rule broken in a new place.
 */
export function krakenPair(coin: string, currency: string): string {
  return `${coin.trim().toUpperCase()}/${currency.trim().toUpperCase()}`;
}

/** The REST request that seeds one range of one coin. */
export function seedUrl(pair: string, range: RangeKey, nowMs: number): string {
  const { intervalMin, windowMs } = RANGES[range];
  const since = Math.floor((nowMs - windowMs) / 1000);
  return `${KRAKEN_REST}/OHLC?pair=${encodeURIComponent(pair)}&interval=${intervalMin}&since=${since}`;
}

export type Seed =
  | { bars: LiveBar[]; gaveUp?: undefined }
  | { bars: []; gaveUp: true }
  | { refused: string }
  | { throttled: true };

/**
 * A REST OHLC body to one range's bars, or the reason the feed gave for none.
 *
 * THE RESULT IS KEYED BY WHATEVER NAME KRAKEN CHOSE, which is not always the
 * one asked for — `XBTEUR` comes back as `XXBTZEUR`. Taking the one key that is
 * not `last` is the reading that survives a rename.
 *
 * `through`: every bar but the last is complete, so it has seen its last
 * minute. The last is the bar being formed, and is marked as having seen only
 * its first — so any minute the socket reports for it is taken as newer.
 */
export function barsFromRest(body: unknown, range: RangeKey): Seed {
  const b = body as { error?: unknown; result?: Record<string, unknown> };
  const errors = Array.isArray(b?.error) ? b.error.map(String) : [];
  /* A RATE LIMIT IS THIS APP'S PACE, NOT THE MARKET. A throttle printed as a
     refusal would tell the reader a coin that trades all day has no market. */
  if (errors.some((e) => /too many requests|rate limit/i.test(e))) return { throttled: true };
  if (errors.length) return { refused: readableError(errors[0]!) };

  const key = Object.keys(b?.result ?? {}).find((k) => k !== "last");
  const rows = key ? b.result![key] : undefined;
  if (!Array.isArray(rows)) return { refused: "no recent trades in this currency" };

  const span = RANGES[range].intervalMin * MINUTE;
  const bars: LiveBar[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const time = Number(r[0]), open = Number(r[1]), close = Number(r[4]);
    if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(close)) continue;
    const start = time * 1000;
    bars.push({ t: iso(start), open, close, through: iso(start + span - MINUTE) });
  }
  const trimmed = trim(bars, range);
  const last = trimmed.at(-1);
  if (last) trimmed[trimmed.length - 1] = { ...last, through: last.t };
  return { bars: trimmed };
}

/** What the Server has for one coin over one range. */
export type CoinAnswer =
  | { bars: LiveBar[] }
  /** The PAIR has no answer: asking again soon would get the same one. */
  | { refused: string }
  /** The FEED did not answer. Says nothing about the pair; `down` is the detail. */
  | { down: string };

/**
 * A REST body as the Server reads it: the pair refused, or the feed down.
 *
 * ONLY AN UNKNOWN PAIR IS A REFUSAL. A throttle, a service error or a body that
 * is not an OHLC answer is the feed's state, and filing it against the coin
 * would take a coin that trades all day out of the answer.
 */
export function coinAnswer(body: unknown, range: RangeKey, currency: string): CoinAnswer {
  const errors = (body as { error?: unknown } | null)?.error;
  const said = Array.isArray(errors) ? errors.map(String) : [];
  if (said.some((e) => UNKNOWN_PAIR.test(e))) return { refused: `no live market in ${currency}` };
  if (said.length) return { down: said[0]! };
  const seed = barsFromRest(body, range);
  return "bars" in seed && !seed.gaveUp ? { bars: seed.bars } : { down: "an answer with no prices in it" };
}

/**
 * Bars to the points of a line, and where the range began.
 *
 * A CLOSE IS STAMPED AT ITS BAR'S END, not its start: beside securities in one
 * summed line, a four-hour bar stamped at its start would put noon's price at
 * 08:00. The bar being formed has not ended, so it is stamped `asOf`.
 *
 * `previous` IS THE FIRST BAR'S OPEN. A coin has no session and no close; a Day
 * is the last 24 hours, and the change is measured from where it began.
 */
export function coinPoints(bars: LiveBar[], range: RangeKey, asOf: string):
  { points: Array<{ t: string; price: number }>; previous?: number } {
  const span = RANGES[range].intervalMin * MINUTE;
  const now = Date.parse(asOf);
  return {
    points: bars.map((b) => ({ t: iso(Math.min(Date.parse(b.t) + span, now)), price: b.close })),
    previous: bars[0] && bars[0].open > 0 ? bars[0].open : undefined,
  };
}

/** The message that subscribes a set of pairs: one channel, one-minute bars, snapshot on. */
export function subscribeMessage(pairs: string[]): string {
  return JSON.stringify({
    method: "subscribe",
    params: { channel: "ohlc", symbol: pairs, interval: TICK_INTERVAL_MIN, snapshot: true },
  });
}

/** What one socket message means to the view. Anything else is ignored. */
export type LiveEvent =
  | { kind: "tick"; pair: string; tick: Tick }
  | { kind: "refused"; pair: string; reason: string };

/**
 * One WebSocket frame to the events in it.
 *
 * A snapshot and an update carry the same bar shape, and both mean "this is
 * the minute that starts at `interval_begin`" — an update to the minute being
 * formed restates it, it does not add one.
 */
export function readMessage(raw: string): LiveEvent[] {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw); } catch { return []; }

  if (m.method === "subscribe" && m.success === false && typeof m.symbol === "string") {
    return [{ kind: "refused", pair: m.symbol, reason: readableError(String(m.error ?? "")) }];
  }
  if (m.channel !== "ohlc" || !Array.isArray(m.data)) return [];

  const out: LiveEvent[] = [];
  for (const d of m.data as Array<Record<string, unknown>>) {
    const open = Number(d.open), close = Number(d.close);
    const begin = typeof d.interval_begin === "string" ? Date.parse(d.interval_begin) : NaN;
    if (typeof d.symbol !== "string" || !Number.isFinite(open) || !Number.isFinite(close)
      || !Number.isFinite(begin)) continue;
    out.push({ kind: "tick", pair: d.symbol, tick: { t: iso(begin), open, close } });
  }
  return out;
}

/**
 * Fold one minute into one range's bars.
 *
 * The minute lands in the bar whose interval contains it. If that bar is held,
 * its close becomes the minute's — unless the bar has already seen a LATER
 * minute, which is what a reconnect's replayed snapshot looks like. If it is
 * newer than every bar, it opens one. If it is older than every bar, it is
 * dropped: a bar before the window would stretch the line past its label.
 */
export function foldTick(bars: LiveBar[], tick: Tick, range: RangeKey): LiveBar[] {
  const span = RANGES[range].intervalMin * MINUTE;
  const t = iso(Math.floor(Date.parse(tick.t) / span) * span);

  const i = bars.findIndex((b) => b.t === t);
  if (i >= 0) {
    const held = bars[i]!;
    if (tick.t < held.through) return bars;
    const next = bars.slice();
    next[i] = { ...held, close: tick.close, through: tick.t };
    return next;
  }
  const last = bars.at(-1);
  if (last && t < last.t) return bars;
  return trim([...bars, { t, open: tick.open, close: tick.close, through: tick.t }], range);
}

/** An empty series for every range. */
export function emptySeries(): Record<RangeKey, LiveBar[]> {
  return Object.fromEntries(RANGE_KEYS.map((k) => [k, []])) as unknown as Record<RangeKey, LiveBar[]>;
}

/**
 * Make room for every pair the view now holds, keeping what already streams.
 *
 * State built once at mount would drop every tick for a coin a sync added
 * while the view was open, and its tile would wait for a first price for ever.
 * Returns the same object when nothing is new, so a re-render does not churn.
 */
export function withPairs(
  state: Record<string, LiveCoin>, pairs: Array<{ coin: string; pair: string }>,
): Record<string, LiveCoin> {
  const missing = pairs.filter((p) => !state[p.pair]);
  if (!missing.length) return state;
  const next = { ...state };
  for (const p of missing) next[p.pair] = { coin: p.coin, pair: p.pair, series: emptySeries() };
  return next;
}

/** Apply one event to the view's state: a tick folds into EVERY range. Pure. */
export function applyEvent(
  state: Record<string, LiveCoin>, ev: LiveEvent,
): Record<string, LiveCoin> {
  const coin = state[ev.pair];
  if (!coin) return state;   // a pair this view never asked for
  if (ev.kind === "refused") return { ...state, [ev.pair]: { ...coin, refused: ev.reason } };
  const series = { ...coin.series };
  for (const k of RANGE_KEYS) series[k] = foldTick(series[k], ev.tick, k);
  return { ...state, [ev.pair]: { ...coin, refused: undefined, series } };
}

/**
 * Fold one range's REST seed in, whenever it lands.
 *
 * NOT TICK BY TICK, because the seed and the socket race. When the socket's
 * snapshot arrives first, every seed bar is older than the line and would be
 * dropped — two and a half hours drawn under a label saying a day. So the two
 * sets are unioned by start. Where both hold a slot, the SEED'S OPEN wins —
 * the socket only saw the minutes since it connected, so its open is a
 * mid-bar price — and the close of whichever has seen the later minute.
 *
 * A refusal is recorded only while every range is empty. A rate-limited seed
 * for a pair the socket is already streaming is not a reason to say there is
 * no line.
 */
export function applySeed(
  state: Record<string, LiveCoin>, pair: string, range: RangeKey, seed: Seed,
): Record<string, LiveCoin> {
  const coin = state[pair];
  if (!coin || "throttled" in seed) return state;
  if ("refused" in seed) {
    const any = RANGE_KEYS.some((k) => coin.series[k].length);
    return any ? state : { ...state, [pair]: { ...coin, refused: seed.refused } };
  }
  if (seed.gaveUp) {
    const seeded = { ...coin.seeded, [range]: true as const };
    const gaveUp = { ...coin.gaveUp, [range]: true as const };
    return { ...state, [pair]: { ...coin, seeded, gaveUp } };
  }
  const by = new Map(seed.bars.map((b) => [b.t, b]));
  for (const live of coin.series[range]) {
    const seeded = by.get(live.t);
    if (!seeded) { by.set(live.t, live); continue; }
    const newer = live.through >= seeded.through ? live : seeded;
    by.set(live.t, { t: live.t, open: seeded.open, close: newer.close, through: newer.through });
  }
  const series = { ...coin.series, [range]: trim([...by.values()], range) };
  const seeded = { ...coin.seeded, [range]: true as const };
  const gaveUp = { ...coin.gaveUp };
  delete gaveUp[range];
  return { ...state, [pair]: { ...coin, refused: undefined, series, seeded, gaveUp } };
}

/**
 * The figures a line supports: where it ends, and how far it moved.
 *
 * THE CHANGE IS MEASURED OVER THE BARS DRAWN, from the first bar's OPEN to the
 * last bar's close, and `since` names where that is. A coin listed this morning
 * has a shorter line, and a week's label printed over six hours of bars is a
 * figure that names a span it was not measured over.
 */
export function readLine(bars: LiveBar[]):
  { last: number; change: number; since: string; asOf: string } | null {
  const first = bars[0], last = bars.at(-1);
  if (!first || !last || !(first.open > 0)) return null;
  return { last: last.close, change: (last.close / first.open - 1) * 100, since: first.t, asOf: last.through };
}

/**
 * Keep one range's window, oldest first.
 *
 * BY TIME AS WELL AS BY COUNT. A tab that slept for six hours reconnects and
 * appends its newest bar to a seed that ended when it fell asleep; a cap on the
 * count alone would keep both and draw thirty hours under a label saying a day.
 * The window is measured back from the newest bar.
 */
function trim(bars: LiveBar[], range: RangeKey): LiveBar[] {
  const { intervalMin, windowMs } = RANGES[range];
  const sorted = bars.slice().sort((a, b) => a.t.localeCompare(b.t));
  const newest = sorted.at(-1);
  if (!newest) return sorted;
  const floor = Date.parse(newest.t) - windowMs;
  return sorted.filter((b) => Date.parse(b.t) > floor).slice(-(windowMs / (intervalMin * MINUTE)));
}

const iso = (ms: number) => new Date(ms).toISOString();

const UNKNOWN_PAIR = /unknown asset pair|pair not supported/i;

/**
 * Kraken's error strings, made readable and venue-free. ONE IS RECOGNISED and
 * everything else gets the app's own sentence: the venue's messages do not name
 * it today, and passing them through would make "the venue is never named on
 * screen" a fact about Kraken's copywriting rather than about this file.
 */
function readableError(e: string): string {
  if (UNKNOWN_PAIR.test(e)) return "no live market in this currency";
  return "the live feed refused the request";
}
