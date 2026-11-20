/* ---------------------------------------------------------------------------
   Foreign exchange, from Frankfurter (ECB reference rates).

   Deliberately NOT Yahoo, even though Yahoo would serve EURUSD=X and save a
   dependency. Three reasons:

     - No quotas at all, and explicitly free for commercial use. Yahoo's
       endpoints are unofficial and throttled; spending that budget on FX
       instead of on instrument prices is a poor trade.
     - ECB reference rates are what most European tax authorities recognise.
       If a figure here ever has to be defended, it should match an official
       published series rather than a broker's mid-market snapshot.
     - It is self-hostable, so the one input that every valuation depends on
       need not rest on a scraped endpoint.

   ECB publishes on TARGET business days only. Weekends and holidays have no
   rate, so lookups walk backwards to the last published day rather than
   failing — a Saturday valuation uses Friday's rate, which is also what the
   tax rules assume.
--------------------------------------------------------------------------- */

import { requestTimeout } from "@/lib/sources/timeout";

const BASE = "https://api.frankfurter.dev/v1";

export type FxPoint = { date: string; rate: number };

/**
 * Daily rates: units of `quote` per 1 EUR.
 *
 * Frankfurter is EUR-based natively, which is convenient here because the
 * portfolio is too — conversion into base is always a division, and there is
 * no chain of cross-rates to get the wrong way round.
 */
export async function fetchFxSeries(
  quote: string, from: string, to = new Date().toISOString().slice(0, 10),
): Promise<FxPoint[]> {
  if (quote === "EUR") return [];
  const url = `${BASE}/${from}..${to}?base=EUR&symbols=${encodeURIComponent(quote)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(requestTimeout.ms) });
  if (!res.ok) throw new Error(`Frankfurter ${res.status} for ${quote}`);
  const body = await res.json() as { rates?: Record<string, Record<string, number>> };
  return Object.entries(body.rates ?? {})
    .map(([date, r]) => ({ date, rate: r[quote]! }))
    .filter((p) => Number.isFinite(p.rate))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Currencies Frankfurter publishes, so an unsupported one fails early. */
export async function supportedCurrencies(): Promise<Set<string>> {
  try {
    const res = await fetch(`${BASE}/currencies`, { headers: { Accept: "application/json" } });
    if (!res.ok) return new Set();
    return new Set(Object.keys(await res.json() as Record<string, string>));
  } catch {
    return new Set();
  }
}
