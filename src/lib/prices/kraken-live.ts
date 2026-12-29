import type { RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   Coin prices from Kraken's REST bars, read for the Server. No network in this
   file.

   THE SERVER READS IT, AND NO BROWSER. The Crypto reading used to seed these
   bars itself and stream one-minute bars over a socket. That made a coin's
   price a thing only a browser knew: the API, the MCP server and the iPhone
   app could not see it, and Today left coins out of the portfolio it was
   describing. It now comes in the same answer as the securities, checked every
   thirty seconds. The socket, its tick folding and its reconnects went with
   it. No tail was needed: the last row of every interval is the bar being
   formed and its close is the current price (measured 2026-12-29).

   THE LIVE LAYER IS NOT THE PRICE PROVIDER, and the split is measured rather
   than preferred. Binance stays the provider of the DAILY CLOSES the totals,
   returns and drawdown are built from, because Kraken's REST OHLC is still
   hard-capped at 721 daily bars — fetched again on 2026-10-04, it began
   2024-10-13 whatever `since` said. Moving the history to Kraken would not
   produce a shorter chart, it would produce a time-weighted return measured
   from the wrong day. `binance.ts` records the original measurement. So this is
   one venue for one question — what is the coin doing NOW — and it never
   writes a price back.

   POSITIONAL ROWS, AGAIN. The REST row is `[time, open, high, low, close, vwap,
   volume, count]`, and index 1 and index 4 are both plausible prices for the
   bar — the trap `candleFromKline` already names for Binance. Pinned by a test.

   THE VENUE IS NEVER NAMED ON SCREEN. Which feed the app reads is the
   operator's decision, not the reader's concern, and every reason this file
   hands back names a condition — no market in this currency — that is just as
   actionable without it.
--------------------------------------------------------------------------- */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The shared ranges this feed can draw, each with the bar it is drawn in, inside
 * the 720-bar cap. Keys, labels and order belong to `time-range.ts`.
 */
export const RANGES: Record<RangeKey, { intervalMin: number; windowMs: number }> = {
  day: { intervalMin: 15, windowMs: 24 * HOUR },
  week: { intervalMin: 60, windowMs: 7 * 24 * HOUR },
  month: { intervalMin: 240, windowMs: 30 * 24 * HOUR },
  year: { intervalMin: 1440, windowMs: 365 * 24 * HOUR },
};

export const KRAKEN_REST = "https://api.kraken.com/0/public";

/** One bar, reduced to what a line and its change read. `t` is the bar's start, ISO. */
export type LiveBar = { t: string; open: number; close: number };

/**
 * The coin ticker behind a security id, or null when it is not a coin.
 *
 * `coin:BTC` is minted by the crypto import FROM the asset class, so reading the
 * ticker back out is reading the one thing the key was built to carry — the
 * import does the same. What this must NOT do is decide membership: that is
 * `inferAssetClass`, and an exchange-traded product with "Bitcoin" in its name
 * passes it with an ISIN for an id. It has no live pair, and null here is how
 * it is left without one rather than priced under a guessed ticker.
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
 * converted at, and today's rate applied to it would be the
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

/** What the Server has for one coin over one range. */
export type CoinAnswer =
  | { bars: LiveBar[] }
  /** The PAIR has no answer: asking again soon would get the same one. */
  | { refused: string }
  /** The FEED did not answer. Says nothing about the pair; `down` is the detail. */
  | { down: string };

/**
 * A REST OHLC body as the Server reads it: the bars, the pair refused, or the
 * feed down.
 *
 * ONLY AN UNKNOWN PAIR IS A REFUSAL. A throttle, a service error or a body that
 * is not an OHLC answer is the feed's state, and filing it against the coin
 * would take a coin that trades all day out of the answer.
 *
 * THE RESULT IS KEYED BY WHATEVER NAME KRAKEN CHOSE, which is not always the
 * one asked for — `XBTEUR` comes back as `XXBTZEUR`. Taking the one key that is
 * not `last` is the reading that survives a rename.
 */
export function coinAnswer(body: unknown, range: RangeKey, currency: string): CoinAnswer {
  const b = body as { error?: unknown; result?: Record<string, unknown> } | null;
  const said = Array.isArray(b?.error) ? b.error.map(String) : [];
  if (said.some((e) => UNKNOWN_PAIR.test(e))) return { refused: `no live market in ${currency}` };
  if (said.length) return { down: said[0]! };

  const key = Object.keys(b?.result ?? {}).find((k) => k !== "last");
  const rows = key ? b!.result![key] : undefined;
  if (!Array.isArray(rows)) return { down: "an answer with no prices in it" };

  const bars: LiveBar[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const time = Number(r[0]), open = Number(r[1]), close = Number(r[4]);
    if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(close)) continue;
    bars.push({ t: iso(time * 1000), open, close });
  }
  return { bars: trim(bars, range) };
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

/**
 * Keep one range's window, oldest first, measured back from the newest bar. BY
 * TIME AS WELL AS BY COUNT: a quiet pair's rows can reach further back than the
 * label says.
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
