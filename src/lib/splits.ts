import type { Security } from "@/domain/market";
import type { Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   What a split does to a fill's share count — ONE COPY, because two readers
   need it and they must not disagree.

   `performance.ts` restates every fill into TODAY's shares so lots and returns
   come out right; the importer's rebuild of a derived source's depot folds the
   same fills into positions. If one restates and the other does not, the same
   position reads 9 in one place and 3 in the other, and both look like a
   share count (ADR-0018 — the price feed is the only source of split truth).

   TWO RULES THAT BELONG HERE AND NOWHERE ELSE:

   - ONLY SPLITS AFTER THE TRADE restate it. A fill on or after the split date
     was written in the post-split share count already.
   - A SPLIT RESTATES QUANTITY, NEVER MONEY. Callers multiply the share count
     by the factor and leave every amount and cost alone.

   The scope comes in because the symbol a split is keyed on is a shared-store
   fact (`securities.resolve`), not something a transaction row carries.
--------------------------------------------------------------------------- */

/**
 * The factor that turns a fill's raw quantity into today's shares, for any
 * (security, date). 1 for a security with no resolved symbol or no split after
 * the date, which is the answer for everything the price feed has not heard of.
 */
export async function splitFactors(
  scope: Scope,
  /** Pass the list when the caller has already read it, to save a second read. */
  securities?: Security[],
): Promise<(securityId: string, date: string) => number> {
  return (await splitCalendar(scope, securities)).factorFor;
}

/**
 * What the price feed knows about splits, read once: the factor that restates a
 * fill, and the ratios dated on one particular day.
 *
 * ONE READ OF `priceSplits` FOR BOTH, because the two answers are the same fact
 * viewed twice and a caller that wants both (`performance.ts` § loadTrades)
 * should not pay for the list twice.
 */
export async function splitCalendar(
  scope: Scope,
  /** Pass the list when the caller has already read it, to save a second read. */
  securities?: Security[],
): Promise<{
  /** The factor that turns a raw quantity into today's shares. */
  factorFor: (securityId: string, date: string) => number;
  /** New shares per old, for every split the feed dates EXACTLY on `date`. */
  ratiosOn: (securityId: string, date: string) => number[];
}> {
  securities ??= await scope.shared.securities.list();
  const symbolFor = new Map(securities.map((sec) => [sec.id, sec.symbol]));

  const bySymbol = new Map<string, Array<{ date: string; ratio: number }>>();
  for (const sp of await scope.shared.priceSplits.list()) {
    bySymbol.set(sp.symbol, [...(bySymbol.get(sp.symbol) ?? []), sp]);
  }
  const eventsFor = (securityId: string) => {
    const symbol = symbolFor.get(securityId) ?? null;
    return symbol ? bySymbol.get(symbol) ?? [] : [];
  };

  return {
    factorFor: (securityId, date) =>
      eventsFor(securityId).filter((e) => e.date > date).reduce((f, e) => f * e.ratio, 1),
    ratiosOn: (securityId, date) =>
      eventsFor(securityId).filter((e) => e.date === date).map((e) => e.ratio),
  };
}

/* ---------------------------------------------------------------------------
   A SPLIT THE BROKER BOOKED AS A SELL AND A BUY (ADR-0018) — ONE PREDICATE.

   Trading 212 records a split as two ordinary fills on the split day: the old
   shares sold, the new ones bought, at equal cash. Khipu applies the split from
   the price feed, so a stored pair would be applied twice: the sell reads as a
   disposal (a phantom realised gain), the buy adds the new count on top of a
   count the feed already restated, and the reconstructed position reads about
   double the broker's with a critical "do not match" signal beside it.

   TWO CALLERS, ONE SHAPE TEST, so they cannot disagree on what a pair is:

   - the ADAPTER, at import, which knows nothing of the feed and so decides on
     the shape alone and drops the pair for good;
   - every READER, for pairs ALREADY STORED (transactions are append-only and no
     Operation deletes an imported row), which additionally requires that the
     feed has a split on that day with that ratio. A same-day equal-cash round
     trip that the feed does not corroborate is a real trade and stays one.

   THE SHAPE: one sell and one buy of one instrument in one account on one day,
   at equal cash, whose quantities are in a WHOLE-NUMBER ratio of at least 2
   (equal quantities at equal cash is a wash trade, not a split).
--------------------------------------------------------------------------- */

/** What the shape test reads of a fill. Currency and movement are checked only when stated. */
export type SplitPairLeg = {
  /** Signed: negative on the sell. */
  quantity: number;
  /** Signed cash in the transaction's currency. */
  amount: number;
  currency?: string;
  /** A `transfer` is a delivery of shares, never one half of a trade pair. */
  movement?: string | null;
};

export type SplitLegRow = SplitPairLeg & { securityId: string; accountId: string; date: string };

/** Cash that two legs of one pair may differ by: each is rounded to the cent on its own. */
const SPLIT_CASH_TOLERANCE = 0.01;

/** How far a quantity ratio may sit from a whole number: float error, not a different ratio. */
const WHOLE_RATIO_TOLERANCE = 1e-6;

/**
 * New shares per old for a sell/buy pair that has a split's shape, or undefined.
 * 5 sold and 25 bought is 5, and 10 sold and 2 bought is 0.2, which is how the
 * price feed states a reverse split.
 */
function splitPairRatio(sell: SplitPairLeg, buy: SplitPairLeg): number | undefined {
  if (!(sell.quantity < 0 && buy.quantity > 0)) return undefined;
  if (sell.movement === "transfer" || buy.movement === "transfer") return undefined;
  if (sell.currency !== undefined && buy.currency !== undefined && sell.currency !== buy.currency) {
    return undefined;
  }
  if (!sell.amount || Math.abs(sell.amount + buy.amount) > SPLIT_CASH_TOLERANCE) return undefined;
  const sold = -sell.quantity;
  const big = Math.max(sold, buy.quantity), small = Math.min(sold, buy.quantity);
  const ratio = big / small;
  if (ratio < 2 || Math.abs(ratio - Math.round(ratio)) > WHOLE_RATIO_TOLERANCE) return undefined;
  return buy.quantity / sold;
}

/**
 * Pair the legs of ONE instrument on ONE day in ONE account. Each leg joins at
 * most one pair, so two same-day pairs of one size are two pairs, not a tangle.
 * `accept` lets a reader demand more than the shape — the feed's agreement.
 */
export function pairSplitLegs<T extends SplitPairLeg>(
  legs: readonly T[], accept: (ratio: number) => boolean = () => true,
): Array<{ sell: T; buy: T; ratio: number }> {
  const buys = legs.filter((l) => l.quantity > 0);
  const used = new Set<T>();
  const pairs: Array<{ sell: T; buy: T; ratio: number }> = [];
  for (const sell of legs.filter((l) => l.quantity < 0)) {
    for (const buy of buys) {
      if (used.has(buy)) continue;
      const ratio = splitPairRatio(sell, buy);
      if (ratio === undefined || !accept(ratio)) continue;
      used.add(buy);
      pairs.push({ sell, buy, ratio });
      break;
    }
  }
  return pairs;
}

/** A ratio the way a reader expects a split to be named: 5:1, or 1:5 for a reverse. */
export const splitRatioLabel = (ratio: number): string =>
  ratio >= 1 ? `${Math.round(ratio)}:1` : `1:${Math.round(1 / ratio)}`;

/**
 * The stored rows that are a broker-reported split pair the feed also knows —
 * for a READER to leave out. Returns the rows themselves; nothing is deleted.
 */
export function brokerSplitLegs<T extends SplitLegRow>(
  rows: readonly T[],
  /** `splitCalendar(...).ratiosOn`. */
  ratiosOn: (securityId: string, date: string) => number[],
): Set<T> {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const key = `${r.securityId}|${r.accountId}|${r.date}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out = new Set<T>();
  for (const legs of groups.values()) {
    if (legs.length < 2) continue;
    const feed = ratiosOn(legs[0]!.securityId, legs[0]!.date);
    if (!feed.length) continue;
    // Relative, because a reverse split's 0.2 must match as tightly as a 5.
    const known = (ratio: number) =>
      feed.some((f) => Math.abs(f - ratio) <= ratio * WHOLE_RATIO_TOLERANCE);
    for (const { sell, buy } of pairSplitLegs(legs, known)) { out.add(sell); out.add(buy); }
  }
  return out;
}
