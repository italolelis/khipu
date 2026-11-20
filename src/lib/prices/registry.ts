import type { PriceProvider } from "./types";
import { yahooProvider } from "./yahoo";
import { binanceProvider } from "./binance";

/**
 * Price providers, best first.
 *
 * TWO, AND THEY DO NOT COMPETE. Yahoo covers every security in this portfolio
 * with a euro quote and a decade of history, for free and without a key. It
 * covers no crypto worth trusting, and crypto has no ISIN for it to resolve
 * against in the first place — so Binance is not a fallback for Yahoo, it is
 * the provider for a different asset class.
 *
 * `getProvider` still returns the FIRST as the default, which keeps every
 * existing caller on Yahoo. Crypto has to ask for Binance by name; nothing
 * should ever be routed here by a guess about what an identifier looks like.
 */
export const PROVIDERS: PriceProvider[] = [yahooProvider, binanceProvider];

export const getProvider = (id?: string) =>
  PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;

/**
 * Turn a broker's internal ticker into a Yahoo symbol.
 *
 * Trading 212 encodes the exchange in the ticker itself — VWCEd_EQ is the Xetra
 * listing of VWCE, VUSAl_EQ the London one, MSFT_US_EQ plain MSFT — so the
 * exchange is already known and guessing beats searching. Searching an ISIN
 * tends to surface the London listing in pence even when the position is held
 * on Xetra in euros.
 *
 * This is only ever a HINT: resolution probes it, and silently falls back to
 * the ISIN search when the guess returns no data (FB_US_EQ, for instance, is
 * Meta's retired ticker and no longer charts).
 */
const T212_EXCHANGE: Record<string, string> = {
  d: ".DE",   // Xetra / Deutschland
  l: ".L",    // London
  a: ".AS",   // Amsterdam
  m: ".MI",   // Milan
  p: ".PA",   // Paris
  s: ".SW",   // Swiss
};

export function brokerTickerToSymbol(ticker?: string | null): string | undefined {
  if (!ticker) return undefined;
  const m = /^([A-Z0-9.]+?)([a-z]?)_(?:([A-Z]{2})_)?EQ$/.exec(ticker);
  if (!m) return undefined;
  const [, base, suffix, country] = m;
  if (country === "US") return base;
  if (suffix && T212_EXCHANGE[suffix]) return `${base}${T212_EXCHANGE[suffix]}`;
  return base;
}
