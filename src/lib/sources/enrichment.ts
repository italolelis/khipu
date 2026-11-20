import type { Scope } from "@/lib/scope";

/**
 * Market-value enrichment that survives a re-import.
 *
 * Holdings are deleted and rewritten on every import. A source that REPORTS
 * its positions carries its own prices and loses nothing, but one that DERIVES
 * them reconstructs shares and cost from transaction history — which has no
 * prices in it at all. So every re-import silently threw away whatever the
 * price feed had written, and `coalesce(market_value, value)` then presented
 * cost basis as a valuation with nothing on screen to say so.
 *
 * WHAT IS CARRIED IS THE PRICE, NOT THE TOTAL. The whole point of a rebuild is
 * that the share count changes, and a market value is shares times price.
 * Found in testing: a depot rebuild corrected one position from about 19 shares
 * to under one after a transfer out finally arrived, and carrying the old total
 * across would have valued a fraction of a share at the price of nineteen.
 *
 * A MANUAL FIGURE IS CARRIED WHOLE, because it is a statement about the total
 * rather than about a price, and `marketValueSource` already ranks it above a
 * computed one. Where the two then disagree the price sync reports it instead
 * of quietly resolving it.
 */

/** The enrichment found on a holding before the import deleted it. */
export type PriorEnrichment = {
  marketValue: number;
  /** The share count the stored value was computed against. */
  shares: number | null;
  marketValueAsOf: string | null;
  marketValueSource: string | null;
};

/** What to write onto the replacement row. */
export type CarriedEnrichment = {
  marketValue: number;
  marketValueAsOf: string | null;
  marketValueSource: string | null;
};

/**
 * Re-apply a deleted row's enrichment to its replacement.
 *
 * Returns null when nothing can honestly be carried — no prior value, or no
 * share count on either side to turn that value into a price. Unpriced is the
 * correct answer there; inventing one is how cost ends up labelled as value.
 */
export function carryEnrichment(
  incomingShares: number | null | undefined,
  prior: PriorEnrichment | undefined,
): CarriedEnrichment | null {
  if (!prior) return null;

  const { marketValue, shares, marketValueAsOf, marketValueSource } = prior;
  if (!Number.isFinite(marketValue)) return null;
  const carried = { marketValue, marketValueAsOf, marketValueSource };

  /* THE SHARE COUNT DID NOT MOVE, so the stored value still describes the
     position and is carried untouched whatever its source. This is also the
     common case — a redundant re-upload — and dividing by a share count only
     to multiply it back would return a value a few bits off the stored one,
     drifting a little further on every import. */
  if (incomingShares === shares) return carried;

  /* A HAND-TYPED FIGURE CANNOT BE RESCALED, because it states a total rather
     than a price. Once the rebuild moves the share count that total describes
     a position which no longer exists, and re-applying it whole is the very
     error this module exists to prevent — a manual €10,000 struck against the
     0.63 shares that remained of 20.63 reads as a thirtyfold gain. Nothing
     downstream would catch it either: `valueHoldings` declines to correct a
     manual figure, and the portfolio counts the row as priced.
     So it is dropped. The position goes unpriced and asks to be entered
     again, which is recoverable; a confident wrong number is not. */
  if (marketValueSource === "manual") {
    return shares == null ? carried : null;
  }

  // Below here the value is only meaningful as shares × price, so both counts
  // have to be usable. A zero or missing denominator has no price hiding in it.
  if (shares == null || !Number.isFinite(shares) || shares === 0) return null;
  if (incomingShares == null || !Number.isFinite(incomingShares)) return null;

  return {
    marketValue: incomingShares * (marketValue / shares),
    marketValueAsOf,
    marketValueSource,
  };
}

/**
 * How a replacement row finds the enrichment of the row it replaces.
 *
 * ISIN where there is one, because a rebuild can rename a position — the names
 * come from whichever source last mentioned it — and a renamed position must
 * not lose its price. Name is the fallback for the holdings that have no ISIN
 * at all, which is the only handle they have. The name is prefixed and sits
 * last, so it cannot be mistaken for an ISIN or spell another pair's key.
 *
 * CASE-FOLDED, as `snapshotHoldings` folds the same identity. Most adapters
 * emit ISINs through `toHolding`, which upper-cases them, but Trading 212
 * writes the instrument's own verbatim — and a key that did not fold would
 * fail to find its own stored enrichment, falling silently back to cost basis:
 * precisely the failure this exists to prevent.
 */
export function enrichmentKey(
  accountId: string | null, isin: string | null | undefined, name: string,
): string {
  const identity = isin?.trim() ? isin.trim() : `name:${name.trim()}`;
  return `${accountId ?? ""} ${identity.toUpperCase()}`;
}

/**
 * Every market value currently stored for these accounts, keyed for re-apply.
 *
 * Called before the delete rather than after, so it reads exactly what is
 * about to be destroyed, INSIDE the surrounding unit of work — which since khipu-private#146
 * means through the `tx` store the transaction handed over, not through the
 * outer one. On Postgres those are different pooled clients and a read on the
 * wrong one cannot see the transaction's own writes; `src/domain/store.ts` §
 * transaction carries the consequence. Rows with no market value are skipped:
 * there is nothing to carry, and a present-but-empty entry would only shadow
 * one.
 */
export async function priorEnrichment(
  scope: Scope, accountIds: string[],
): Promise<Map<string, PriorEnrichment>> {
  const out = new Map<string, PriorEnrichment>();
  if (!accountIds.length) return out;

  /* THROUGH THE PORT SINCE khipu-private#146, AND THE ACCOUNT SET IS STILL THE FILTER RATHER
     THAN EVERY HOLDING THE SCOPE OWNS. This reads exactly what is about to be
     destroyed, so widening it would carry another source's enrichment onto this
     source's rebuilt positions — `enrichmentKey` folds the account id into the
     key, so the entries would not collide, but they would be there to be found
     by a later import of a position that happens to share a name.

     `marketValue == null` IS FILTERED HERE AND NOT IN SQL, which is the one
     thing that changed shape. The old query carried `AND market_value IS NOT
     NULL`; `holdings.list()` is a repository read with no predicate for it, and
     pushing one onto the port for this caller alone would be a filter nothing
     else wants. Rows with no market value are skipped for the reason they
     always were: there is nothing to carry, and a present-but-empty entry would
     only shadow one. */
  for (const holding of await scope.store.holdings.list({ accountIds })) {
    if (holding.marketValue == null) continue;
    out.set(enrichmentKey(holding.accountId, holding.isin, holding.name), {
      marketValue: holding.marketValue,
      shares: holding.shares,
      marketValueAsOf: holding.marketValueAsOf,
      marketValueSource: holding.marketValueSource,
    });
  }
  return out;
}
