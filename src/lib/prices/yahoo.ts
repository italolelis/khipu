import type { Candle, PriceProvider, Quote, Resolution, Split } from "./types";

/* ---------------------------------------------------------------------------
   Yahoo Finance — the default provider, and the only one that actually covers
   this portfolio.

   Measured against a typical set of European holdings (2026-07-25) rather than taken on trust:

     every European UCITS ETF held here resolves, quotes in EUR on XETRA, and
     carries 7–10 years of daily closes. Thirty concurrent requests returned in
     371ms with no throttling. No API key.

   The alternatives were tested or read and rejected for this use:
     Stooq          sits behind a JS challenge; the CSV endpoint returns HTML
     EODHD free     20 requests/day — not enough to price 20 instruments daily
     Alpha Vantage  25 requests/day
     Finnhub free   US-focused; UCITS ETF coverage is the gap that matters here

   THE PENCE TRAP. London listings quote in GBp — pence, not pounds. TSTA.L
   comes back as 4217 meaning £42.17. A provider that returns a bare number
   invites a 100x error, so currency travels with every price and normalisation
   happens in exactly one place, below.

   Terms: this is Yahoo's public web endpoint, unofficial and unsupported.
   Fine for one person's own dashboard, not something to build a service on.
   That is precisely why this sits behind a port.
--------------------------------------------------------------------------- */

const CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const SEARCH = "https://query1.finance.yahoo.com/v1/finance/search";

// Yahoo rejects requests without a browser-ish UA.
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
  Accept: "application/json",
};

type ChartMeta = {
  regularMarketPrice?: number; currency?: string;
  fullExchangeName?: string; exchangeName?: string; symbol?: string;
};

/**
 * Politeness delay between calls.
 *
 * Yahoo throttles per IP with no published limit. Thirty concurrent calls from
 * a home connection went through untouched, but the same burst from a shared
 * datacenter address draws a blanket 429 — so requests are serialised with a
 * gap. Twenty instruments still refresh in about four seconds.
 */
const GAP_MS = 180;
let lastCall = 0;
async function pace() {
  const wait = lastCall + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

/**
 * `span` is either a coarse range ("5y") or an explicit `{ from }`.
 *
 * NEVER pass range=max. Yahoo silently downsamples it to MONTHLY bars while
 * still accepting and ignoring `interval=1d`: EUNL.DE returns 203 points for
 * range=max and 4,274 for the same period requested as period1/period2. Asking
 * for the most data and quietly getting the least is a trap worth naming — the
 * series still looks plausible, just wrong.
 */
async function chart(
  symbol: string, span: { range: string } | { from: string }, withEvents = false,
): Promise<{
  meta: ChartMeta; timestamps: number[];
  closes: Array<number | null>; adj: Array<number | null>;
  splits: Record<string, { date?: number; numerator?: number; denominator?: number }>;
} | null> {
  await pace();
  const window = "range" in span
    ? `range=${span.range}`
    : `period1=${Math.floor(Date.parse(span.from) / 1000)}&period2=${Math.floor(Date.now() / 1000)}`;
  // `events=div,split` is what makes `adjclose` appear. Without it Yahoo
  // returns raw closes only, and a dividend looks like a loss.
  const url = `${CHART}/${encodeURIComponent(symbol)}?${window}&interval=1d` +
              (withEvents ? "&events=div,split" : "");
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) return null;
  const body = await res.json();
  const r = body?.chart?.result?.[0];
  if (!r?.meta) return null;
  return {
    meta: r.meta,
    timestamps: r.timestamp ?? [],
    closes: r.indicators?.quote?.[0]?.close ?? [],
    adj: r.indicators?.adjclose?.[0]?.adjclose ?? [],
    splits: r.events?.splits ?? {},
  };
}

/**
 * Normalise a quote to major units.
 *
 * London's GBp is the only common trap, but treating it generically means the
 * next exchange that quotes in minor units is one line, not an outage.
 */
export function normaliseCurrency(price: number, currency: string): { price: number; currency: string } {
  if (currency === "GBp" || currency === "GBX") return { price: price / 100, currency: "GBP" };
  if (currency === "ZAc") return { price: price / 100, currency: "ZAR" };
  return { price, currency };
}

const iso = (epochSeconds: number) => new Date(epochSeconds * 1000).toISOString().slice(0, 10);

export const yahooProvider: PriceProvider = {
  id: "yahoo",
  name: "Yahoo Finance",
  requiresKey: false,
  description:
    "Keyless, and the only free source verified to cover every European UCITS ETF in this " +
    "portfolio with a euro quote on XETRA plus 7–10 years of daily history. Unofficial " +
    "public endpoint — fine for a personal dashboard, not for anything you resell.",

  async resolve({ isin, name, hints = [], listings = [], preferCurrency = "EUR" }): Promise<Resolution | null> {
    // Hints come from the broker's own ticker (which encodes the exchange) and
    // listings from openFIGI (which knows the exchange outright). Both beat
    // searching.
    const candidates: string[] = [...hints, ...listings];
    /* WHAT THE IDENTIFIER VOUCHES FOR: openFIGI's listings and this search's
       answers. A hint outside it is the caller's text alone, and `matchedOn`
       says so: nothing here checks a broker ticker against the ISIN. */
    const corroborated = new Set(listings);

    if (isin) {
      try {
        const res = await fetch(`${SEARCH}?q=${encodeURIComponent(isin)}&quotesCount=10`, { headers: HEADERS });
        if (res.ok) {
          const body = await res.json();
          for (const q of body?.quotes ?? []) {
            if (q?.symbol) { candidates.push(q.symbol); corroborated.add(q.symbol); }
          }
        }
      } catch { /* fall through to name search */ }
    }
    /* Whether the name search below is the only source of candidates: then the
       answer is the caller's free text, and `matchedOn` says so. */
    const byName = !candidates.length && !!name;
    if (byName) {
      try {
        const res = await fetch(`${SEARCH}?q=${encodeURIComponent(name)}&quotesCount=10`, { headers: HEADERS });
        if (res.ok) {
          const body = await res.json();
          for (const q of body?.quotes ?? []) if (q?.symbol) candidates.push(q.symbol);
        }
      } catch { /* nothing more to try */ }
    }
    if (!candidates.length) return null;

    // Probe each candidate and score it. Searching by ISIN tends to return the
    // London listing even for an ETF the user holds on Xetra, so preferring the
    // portfolio currency avoids importing an avoidable FX conversion — and with
    // it, currency noise in every performance figure.
    let best: (Resolution & { score: number }) | null = null;
    for (const symbol of [...new Set(candidates)].slice(0, 6)) {
      const c = await chart(symbol, { range: "5y" });
      if (!c || !c.timestamps.length) continue;
      const { currency } = normaliseCurrency(c.meta.regularMarketPrice ?? 0, c.meta.currency ?? "");
      // Currency dominates: an unnecessary conversion adds FX noise to every
      // return figure. Hint order breaks ties, then depth of history — a
      // near-empty series means a thin secondary listing, not real coverage.
      const hintRank = candidates.indexOf(symbol);
      const score =
        (currency === preferCurrency ? 1000 : 0) +
        (hintRank >= 0 ? 200 - hintRank * 10 : 0) +
        Math.min(c.timestamps.length, 2600) / 10;
      if (!best || score > best.score) {
        best = {
          score, symbol,
          currency: c.meta.currency ?? preferCurrency,
          name: undefined,
          exchange: c.meta.fullExchangeName ?? c.meta.exchangeName,
          historyDays: c.timestamps.length,
        };
      }
    }
    if (!best) return null;
    const { score: _score, ...resolution } = best;
    if (byName) return { ...resolution, matchedOn: "name" };
    if (!corroborated.has(resolution.symbol)) return { ...resolution, matchedOn: "hint" };
    return resolution;
  },

  async history(symbol: string, from: string): Promise<Candle[]> {
    const c = await chart(symbol, { from }, true);
    if (!c) return [];
    const quoteCurrency = c.meta.currency ?? "";
    const out: Candle[] = [];
    for (let i = 0; i < c.timestamps.length; i++) {
      const close = c.closes[i];
      // Yahoo emits nulls for non-trading days inside the series. Carrying the
      // previous close forward here would invent prices; the valuation layer
      // does that deliberately and knows it is doing it.
      if (close == null || !Number.isFinite(close)) continue;
      const date = iso(c.timestamps[i]!);
      if (date < from) continue;
      const adj = c.adj[i];
      out.push({
        date,
        close: normaliseCurrency(close, quoteCurrency).price,
        adjClose: adj != null && Number.isFinite(adj)
          ? normaliseCurrency(adj, quoteCurrency).price : undefined,
      });
    }
    return out;
  },

  async splits(symbol: string, from: string): Promise<Split[]> {
    const c = await chart(symbol, { from }, true);
    if (!c) return [];
    return Object.values(c.splits)
      .filter((s) => s.date && s.numerator && s.denominator)
      .map((s) => ({
        date: iso(s.date!),
        ratio: s.numerator! / s.denominator!,
      }))
      .filter((s) => s.date >= from && Number.isFinite(s.ratio) && s.ratio > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
  },

  async quote(symbol: string): Promise<Quote | null> {
    const c = await chart(symbol, { range: "5d" });
    if (!c?.meta.regularMarketPrice) return null;
    const n = normaliseCurrency(c.meta.regularMarketPrice, c.meta.currency ?? "EUR");
    return {
      symbol,
      price: n.price,
      currency: n.currency,
      asOf: c.timestamps.length ? iso(c.timestamps.at(-1)!) : new Date().toISOString().slice(0, 10),
    };
  },
};
