/* ---------------------------------------------------------------------------
   Which provider prices a security.

   There are two providers and they do not compete: Yahoo covers the securities
   and no crypto worth trusting, Binance covers crypto and nothing else. So
   every security has exactly one right answer and choosing wrong is silent in
   both directions — a coin sent to Yahoo never resolves and sits at cost for
   ever, and a security sent to Binance resolves against whatever coin shares
   its first letters and is priced, plausibly, as a different asset.

   THE RULE IS A DECISION OVER DATA, NEVER A PATTERN MATCH ON AN IDENTIFIER.
   A coin is priced by the crypto provider because it IS a coin — `assetClass`,
   set by the import that read the export — and not because its identifier
   failed to look like an ISIN. The app's own `coin:BTC` key is minted FROM that
   class, so reading the class back out of the key would close a circle: a
   security given that key by any other route would then be priced as a coin,
   and the one fact the key guarantees is only that some source called it that.

   SEPARATE FROM `registry.ts` BECAUSE IT IS A DIFFERENT QUESTION. The registry
   answers "what providers are there"; this answers "which one is this
   instrument's". Keeping it pure — objects in, an id out, no database and no
   network — is what lets the routing be tested at all, and every way it goes
   wrong produces a believable figure rather than an error.
--------------------------------------------------------------------------- */

/* The `assetClass` that means "coin" is a DOMAIN fact, so it lives with the
   holdings module that reads it for allocation, and is re-exported here for the
   callers already importing it from the port. Two literals, one in each file,
   is how a routing rule and an allocation slice come to disagree about what a
   coin is. */
export { CRYPTO_ASSET_CLASS } from "@/lib/portfolio";
import { CRYPTO_ASSET_CLASS } from "@/lib/portfolio";

/**
 * `binanceProvider.id`, and a test asserts they match.
 *
 * Worth the test: `getProvider` answers an id it does not know with the FIRST
 * provider rather than an error, so a typo here would route every coin to
 * Yahoo, resolve none of them, and look exactly like a portfolio waiting for
 * its first sync.
 */
export const CRYPTO_PROVIDER = "binance";

/**
 * The provider id for one security, or undefined to leave it to the registry.
 *
 * `provider` is the decision already stored on the security when its symbol
 * resolved, and it wins. Re-deriving the route on every sync would repoint a
 * security whose class later changed — which happens to a coin sold in full,
 * because its holding row goes and only the trade history is left to rebuild
 * the security from — and the next sync would then re-resolve it at another
 * exchange under the symbol the first one gave it.
 */
export function providerIdFor(
  sec: { assetClass?: string | null; provider?: string | null },
  /** What to use for a security that has no opinion. Usually nothing. */
  fallback?: string,
): string | undefined {
  if (sec.provider) return sec.provider;
  if (sec.assetClass === CRYPTO_ASSET_CLASS) return CRYPTO_PROVIDER;
  return fallback;
}
