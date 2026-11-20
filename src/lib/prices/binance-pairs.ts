import type { Candle } from "./types";

/* ---------------------------------------------------------------------------
   Choosing a crypto pair, and reading a kline. No network in this file.

   THE DANGEROUS PART OF A CRYPTO PRICE PROVIDER IS NOT THE FETCH. It is
   choosing which pair to price against, because a crypto symbol encodes its
   quote currency — BTCEUR and BTCUSDT both answer "what is Bitcoin worth" and
   only one of them answers in euros. Choosing the symbol IS choosing the
   currency, and choosing wrong reads as a fifteen per cent move that nothing on
   screen attributes to a currency.

   The app already learned this shape with equities: the same ETF quotes in EUR
   on Xetra, in USD in London, and sometimes in PENCE. The port's first rule —
   a quote carries its currency — exists because of it. This file is that rule
   applied to an asset class where the currency is a substring.

   WHY IT IS SEPARATE FROM THE PROVIDER. Everything here is a decision over data
   the exchange already sent, and every one of them is invisible once made. They
   are tested against literal symbol lists, because the choosing is the part
   that has to be right and the network is the part that changes.
--------------------------------------------------------------------------- */

/** One entry of `/api/v3/exchangeInfo`, reduced to what the choice needs. */
export type ExchangeSymbol = {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status: string;
};

/**
 * Quote currencies to fall back through, best first.
 *
 * FIXED AND STATED, rather than "the first match in the list". `exchangeInfo`
 * order is the exchange's business and can change without notice — taking
 * whatever came first would silently repoint a holding from USDT to GBP one
 * morning, and every figure derived from it with it.
 *
 * The reporting currency is tried ahead of all of these. USDT and USDC before
 * USD because Binance's deep pairs are the stablecoins; they are treated as USD
 * upstream, which is a simplification worth knowing about — a depeg would make
 * it wrong, and it has never yet been wrong enough to matter for a holding
 * total.
 */
export const QUOTE_PREFERENCE = ["EUR", "USDT", "USDC", "USD", "GBP"] as const;

export type Pair = { symbol: string; currency: string };

/**
 * The best tradable pair for one coin, or null when the exchange has none.
 *
 * `baseAsset` is compared EXACTLY. Matching on the symbol string instead would
 * price ETH against ETHW or ETHFI — different assets that merely start the same
 * way — and that is precisely the identity hazard crypto has and ISINs do not.
 */
export function pickPair(
  symbols: ExchangeSymbol[], coin: string, preferCurrency = "EUR",
): Pair | null {
  const base = coin.trim().toUpperCase();
  // A pair the exchange has halted resolves, stores, and then returns no
  // candles for ever — worse than not resolving at all.
  const mine = symbols.filter((s) => s.baseAsset.toUpperCase() === base && s.status === "TRADING");
  if (!mine.length) return null;

  const order = [preferCurrency.toUpperCase(), ...QUOTE_PREFERENCE];
  for (const want of order) {
    const hit = mine.find((s) => s.quoteAsset.toUpperCase() === want);
    if (hit) return { symbol: hit.symbol, currency: hit.quoteAsset.toUpperCase() };
  }
  return null;
}

/**
 * One kline row to one candle.
 *
 * THE ROW IS A POSITIONAL ARRAY, which is a mistake waiting to happen: index 1
 * is the open and index 4 is the close, and both are plausible prices for the
 * day. Reading the wrong one produces a portfolio that is subtly and
 * permanently wrong, so the indices are named here and pinned by a test.
 *
 * No `adjClose`. A coin pays no dividend and does not split, so offering one
 * would invent a distinction the asset does not have.
 */
export function candleFromKline(row: unknown[]): Candle {
  const openTime = Number(row[0]);
  const close = Number(row[4]);
  if (!Number.isFinite(openTime) || !Number.isFinite(close)) {
    throw new Error(`Unreadable kline row: ${JSON.stringify(row).slice(0, 80)}`);
  }
  return { date: new Date(openTime).toISOString().slice(0, 10), close };
}

const DAY = 86_400_000;

/**
 * Split a date range into pages the endpoint can actually answer.
 *
 * Measured, not assumed: `/api/v3/klines` returns at most 1000 rows however
 * many are asked for, and a single euro pair already has more daily bars than
 * that. One call would quietly return the most recent thousand days and the
 * caller would have no way to know earlier ones existed — a chart that starts
 * three years ago because of a page size, with nothing saying so.
 *
 * Contiguous and non-overlapping: a gap loses days, an overlap spends calls.
 */
export function klineWindows(
  fromMs: number, toMs: number, pageDays: number,
): Array<{ start: number; end: number }> {
  if (!(toMs >= fromMs)) return [];
  const out: Array<{ start: number; end: number }> = [];
  for (let start = fromMs; start <= toMs; start += pageDays * DAY) {
    out.push({ start, end: start + (pageDays - 1) * DAY });
  }
  return out;
}
