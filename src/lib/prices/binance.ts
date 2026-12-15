import { bounded } from "@/lib/sources/timeout";
import type { Candle, PriceProvider, Quote, Resolution } from "./types";
import {
  candleFromKline, klineWindows, pickPair, type ExchangeSymbol,
} from "./binance-pairs";

/* ---------------------------------------------------------------------------
   Binance public market data — the crypto provider.

   MEASURED BEFORE IT WAS CHOSEN (2026-08-02), against the alternatives rather
   than on reputation:

     Binance   real-time ticker with no key, and daily bars for BTCEUR back to
               the pair's listing in January 2020. 1000 bars a call, pageable.
               One ticker call cost 2 of a weight budget in the low thousands.
     Kraken    same real-time, but daily OHLC is hard-capped at 721 bars — two
               years — whatever `since` says. Confirmed by fetching it.
     CoinGecko 365 days on the free tier, and its terms require a visible
               "Powered by CoinGecko" credit and a cache no fresher than 24
               hours, which rules out the real-time half outright.

   Two years is not enough. The returns, drawdown and monthly matrix are built
   from daily bars back to first purchase, so a provider that stops short does
   not produce a shorter chart — it produces a chart with a hole and a
   time-weighted return measured from the wrong day.

   WHY NOT KRAKEN, GIVEN THAT KRAKEN IS THE VENUE BEHIND BUNQ'S CRYPTO. Because
   the basis between two deep BTC/EUR books is a few basis points and the
   history gap is two years. Worth stating rather than leaving as an oddity: the
   price shown is not necessarily the venue the coin is custodied at.

   TERMS, HONESTLY. These are public unauthenticated endpoints. Binance's
   developer documentation does not carry a market-data licence of its own and
   defers to the general terms, which is weaker than Kraken's explicit "own
   benefit" permission. Fine for one person's own dashboard, not something to
   build a service on — which is exactly why this sits behind a port.

   NO ISIN, AND NO SUBSTITUTE FOR ONE. Securities resolve by ISIN, a global
   identifier somebody else guarantees. Crypto has nothing equivalent: each
   aggregator mints its own id and they do not interoperate. Resolution here is
   therefore by COIN SYMBOL against this one exchange's own listing, and the
   result is a pair symbol that only means anything at Binance. That is a real
   limitation rather than a shortcut, and it is why `pickPair` refuses a prefix
   match: ETH must never resolve against ETHW.
--------------------------------------------------------------------------- */

const API = "https://api.binance.com/api/v3";

/** Measured: the endpoint returns at most this many rows however many are asked for. */
const PAGE_DAYS = 1000;

const HEADERS = { Accept: "application/json" };

/* BOUNDED, body included, so a stall is a SourceUnreachable saying "Could not reach
   Binance: no answer within 30 seconds", never the bare DOMException "The operation was
   aborted due to timeout", which reached the reader from a sync whose exchangeInfo stalled. */
async function get<T>(path: string): Promise<T> {
  return bounded("Binance", async (signal) => {
    const res = await fetch(`${API}${path}`, { headers: HEADERS, signal });
    if (!res.ok) {
      throw new Error(`Binance ${path.split("?")[0]} → ${res.status}: ${(await res.text()).slice(0, 160)}`);
    }
    return await res.json() as T;
  });
}

/**
 * The exchange's symbol list, fetched once per process.
 *
 * It is a large document and it changes when a pair is listed or halted, not by
 * the minute. Resolution is already a stored, one-off step — re-downloading the
 * whole catalogue for each of a handful of coins in the same sync would be the
 * only expensive thing this provider does.
 */
let catalogue: Promise<ExchangeSymbol[]> | null = null;

function symbols(): Promise<ExchangeSymbol[]> {
  catalogue ??= get<{ symbols: ExchangeSymbol[] }>("/exchangeInfo")
    .then((r) => r.symbols)
    .catch((e) => { catalogue = null; throw e; });   // a failure must not stick
  return catalogue;
}

/** Share one catalogue read with a full Binance account sync. */
export function getBinanceSymbols(): Promise<ExchangeSymbol[]> { return symbols(); }

export const binanceProvider: PriceProvider = {
  id: "binance",
  name: "Binance",
  requiresKey: false,
  description:
    "Crypto only. Public market data, no key. Real-time last price and daily closes "
    + "back to each pair's listing date. Prices in the reporting currency where a pair "
    + "exists, otherwise in USDT with the currency reported.",

  /**
   * Resolve a COIN, not an instrument.
   *
   * `isin` is ignored because no coin has one. The name or the first hint is
   * read as a ticker — BTC, ETH — which is the only identifier crypto and this
   * exchange agree on.
   */
  async resolve(q): Promise<Resolution | null> {
    const hinted = q.hints?.[0];
    const coin = (hinted ?? q.name ?? "").trim();
    if (!coin) return null;

    const pair = pickPair(await symbols(), coin, q.preferCurrency ?? "EUR");
    if (!pair) return null;
    const found = { symbol: pair.symbol, currency: pair.currency, name: coin.toUpperCase(), exchange: "Binance" };
    /* EITHER WAY THE CALLER'S OWN TEXT: a coin has no identifier for the
       exchange to check a ticker against, so the hint is the only input when
       there is one, and the name when there is not. */
    return { ...found, matchedOn: hinted != null ? "hint" as const : "name" as const };
  },

  async history(symbol: string, from: string): Promise<Candle[]> {
    const fromMs = Date.parse(`${from}T00:00:00Z`);
    if (!Number.isFinite(fromMs)) throw new Error(`Binance history: unreadable from-date ${from}`);

    /* PAGED, because one call caps at a thousand bars and a single euro pair
       already has more than that. Unpaged, this would return the most recent
       thousand days and nothing would say the earlier ones existed. */
    const out = new Map<string, Candle>();
    for (const w of klineWindows(fromMs, Date.now(), PAGE_DAYS)) {
      const rows = await get<unknown[][]>(
        `/klines?symbol=${encodeURIComponent(symbol)}&interval=1d`
        + `&startTime=${w.start}&endTime=${w.end}&limit=${PAGE_DAYS}`,
      );
      // Keyed by date: the windows do not overlap, but a boundary bar arriving
      // in both pages would otherwise duplicate a day in the series.
      for (const r of rows) { const c = candleFromKline(r); out.set(c.date, c); }
      if (!rows.length) continue;
    }
    return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
  },

  async quote(symbol: string): Promise<Quote | null> {
    const r = await get<{ symbol: string; price: string }>(
      `/ticker/price?symbol=${encodeURIComponent(symbol)}`,
    );
    const price = Number(r.price);
    if (!Number.isFinite(price)) return null;

    /* THE CURRENCY COMES FROM THE PAIR, not from the ticker response, which
       does not carry one. The pair's quote asset is the trailing part of the
       symbol and `resolve` already determined it — re-deriving it here by
       string surgery would be a second answer to a question already answered,
       and the two would disagree the first time a pair was renamed. */
    const known = (await symbols()).find((s) => s.symbol === r.symbol);
    if (!known) return null;
    return {
      symbol: r.symbol, price, currency: known.quoteAsset.toUpperCase(),
      asOf: new Date().toISOString().slice(0, 10),
    };
  },
};
