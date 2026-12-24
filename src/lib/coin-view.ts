import { costOf, isCostUnknown } from "@/lib/portfolio";
import {
  coinOf, krakenPair, readLine, TABLE_RANGE, type LiveBar, type LiveCoin,
} from "@/lib/prices/kraken-live";
import { CRYPTO_WAITING, RANGE_LABEL, type RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   What is held, and what it is worth NOW — one row per coin.

   ONE TABLE, NOT TWO. The Crypto reading had a holdings table valued at the
   last price sync and, above it, a live table valued at the feed. Two tables
   for one set of coins is two answers to "what is it worth", a screen apart
   and minutes apart, and a reader has to work out which is current. So the
   holding and the market are one row: what you have, what it cost, and what
   it is worth at the live price — and the synced figure appears only where
   there IS no live price, marked as such.

   EVERY VALUE SAYS WHICH PRICE IT USED. `basis` is `live` or `synced`, and the
   view renders the second differently. Same discipline as a balance being
   `reported` or `derived`: a figure the app had to fall back for says so.

   THE TOTAL FOLLOWS THE PORTFOLIO'S WITHHOLDING RULE. A value total only when
   every coin has a value, and a gain only when there is also a cost base to
   measure against — a part-priced total against a full cost base is simply a
   wrong number. `analysePortfolio` argues it; this is the same rule over the
   coins alone.

   NO NETWORK AND NO REACT. Positions and live state in, rows out, so the
   withholding can be tested at its boundaries instead of read off a screen.
--------------------------------------------------------------------------- */

/** The slice of a portfolio `Position` this reads. */
export type CoinPosition = {
  securityId?: string | null;
  name: string;
  shares?: number | null;
  value: number;
  costBasis?: number | null;
  marketValue?: number | null;
  priced: boolean;
  /** The ticker the provider resolved this to. Absent when it has no listing there. */
  symbol?: string | null;
  assetClass?: string | null;
};

export type Basis = "live" | "synced";

export type CoinRow = {
  /** Stable across renders: the security, or the name for a position without one. */
  key: string;
  name: string;
  /** The live pair, or null for anything that is not a `coin:` security. */
  pair: string | null;
  quantity?: number;
  cost: number;
  /** Cost over quantity. Absent without a quantity — never a division by zero. */
  avgCost?: number;
  /**
   * The live market. `last` as soon as any price has arrived; `day` — the
   * table's sparkline and change, read at `TABLE_RANGE` — only once that range
   * has been SEEDED, because minutes folded off the socket since the page
   * opened are not the range.
   */
  live: { last: number; day?: { change: number; bars: LiveBar[] } } | null;
  /** Live where there is a live price; the last sync's value otherwise; absent if neither. */
  value?: { amount: number; basis: Basis };
  /** Against `cost`, on the same basis as `value`. Absent with no value, no cost base, or an underived cost. */
  gain?: { amount: number; pct: number; basis: Basis };
  /** The cost basis was never derived, so `cost` is not a cost to measure against. */
  costUnknown: boolean;
  /** Nothing to price it from: no position carries a symbol. The provider may have no listing, the resolution may be
   *  pending, or it may have failed; this does not say which. Distinct from a symbol whose price is not yet read. */
  unlisted: boolean;
  /** What the positions with a KNOWN cost cost. Differs from `cost` when one custodian's units have no derivable cost. */
  knownCost: number;
  /** At least one position of the coin has a cost that is known. */
  hasKnownCost: boolean;
  /** Why there is no live price, when the feed said why. */
  refused?: string;
};

/**
 * Group positions per coin and price each one at the best price on hand.
 *
 * ONE ROW PER SECURITY. A Holding is per ACCOUNT, so the same coin at two
 * custody accounts is two positions — the old table listed BTC twice, which
 * read as two different coins. The lots list collapsed the same duplicate.
 *
 * Ordered largest first, by the value shown; a row with no value at the end.
 */
export function coinRows(
  positions: CoinPosition[], state: Record<string, LiveCoin>, currency: string,
): CoinRow[] {
  const groups = new Map<string, CoinPosition[]>();
  for (const p of positions) {
    const key = p.securityId ?? `name:${p.name}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  const rows = [...groups].map(([key, ps]): CoinRow => {
    const coin = coinOf(ps[0]!.securityId);
    const pair = coin ? krakenPair(coin, currency) : null;
    const known = ps.every((p) => p.shares != null && Number.isFinite(p.shares));
    const quantity = known ? ps.reduce((s, p) => s + p.shares!, 0) : undefined;
    const cost = ps.reduce((s, p) => s + costOf(p), 0);
    const costUnknown = ps.some((p) => isCostUnknown(p));
    const knownCost = ps.reduce((s, p) => s + (isCostUnknown(p) ? 0 : costOf(p)), 0);

    const feed = pair ? state[pair] : undefined;
    const bars = feed?.series[TABLE_RANGE] ?? [];
    const line = readLine(bars);
    const live = line
      ? { last: line.last, day: feed?.seeded?.[TABLE_RANGE] && !feed.gaveUp?.[TABLE_RANGE] ? { change: line.change, bars } : undefined }
      : null;

    /* LIVE ONLY WITH A QUANTITY, because the live figure is quantity times
       price. Otherwise the sync's own figure — and only if EVERY position in
       the group was priced, or the sum is part market value, part cost. */
    const value = live && quantity !== undefined
      ? { amount: quantity * live.last, basis: "live" as const }
      : ps.every((p) => p.priced && p.marketValue != null)
        ? { amount: ps.reduce((s, p) => s + p.marketValue!, 0), basis: "synced" as const }
        : undefined;

    return {
      key, name: coin ?? ps[0]!.name, pair, quantity, cost,
      avgCost: quantity && !costUnknown ? cost / quantity : undefined,
      live, value, refused: feed?.refused,
      costUnknown, knownCost, hasKnownCost: ps.some((p) => !isCostUnknown(p)),
      unlisted: !ps.some((p) => p.symbol),
      gain: value && cost > 0 && !costUnknown
        ? { amount: value.amount - cost, pct: (value.amount / cost - 1) * 100, basis: value.basis }
        : undefined,
    };
  });

  return rows.sort((a, b) => (b.value?.amount ?? -1) - (a.value?.amount ?? -1) || a.name.localeCompare(b.name));
}

export type CoinTotals = {
  /** What the coins with a KNOWN cost cost. A coin carried at market is not in it. */
  cost: number;
  /** The coins whose cost is not derivable, by name: what `cost` and `gain` leave out. */
  costExcludes: string[];
  /** Absent with a reason when any coin has no value at all. */
  value?: { amount: number; basis: Basis | "mixed" };
  gain?: { amount: number; pct: number };
  withheld?: string;
};

/**
 * The coins' total, under the same rule as the portfolio's.
 *
 * `mixed` is said rather than hidden: a total that is partly live and partly
 * the last sync is still the best figure on hand, but it is not a live total,
 * and the label has to say which coins it is not live for.
 */
export function coinTotals(rows: CoinRow[]): CoinTotals {
  /* THE KNOWN PART OF EVERY COIN. A coin held at two custodians, one at a known cost and one at none, keeps the
     known one here; it is still named in `costExcludes` and still has no gain and no combined cost. */
  const cost = rows.reduce((s, r) => s + r.knownCost, 0);
  const costExcludes = rows.filter((r) => r.costUnknown).map((r) => r.name);
  const missing = rows.filter((r) => !r.value);
  if (missing.length) {
    /* A coin with no symbol has nothing to price from, so "no price yet" would promise one.
       Said apart from a coin still waiting for its first sync. */
    const unlisted = missing.filter((r) => r.unlisted).length;
    const waiting = missing.length - unlisted;
    const parts = [
      waiting ? `${waiting} ${waiting === 1 ? "coin has" : "coins have"} no price yet` : "",
      unlisted ? `${unlisted} ${unlisted === 1 ? "coin has" : "coins have"} no symbol to price from` : "",
    ].filter(Boolean);
    return { cost, costExcludes, withheld: parts.join(" and ") };
  }
  const amount = rows.reduce((s, r) => s + r.value!.amount, 0);
  const bases = new Set(rows.map((r) => r.value!.basis));
  const basis = bases.size === 1 ? [...bases][0]! : "mixed";
  /* No gain against a cost that was never derived: the market-carried figure would read as cost. */
  const costKnown = costExcludes.length === 0;
  return {
    cost, costExcludes,
    value: { amount, basis },
    gain: cost > 0 && costKnown ? { amount: amount - cost, pct: (amount / cost - 1) * 100 } : undefined,
  };
}

/** The whole holding as one line, and what it does and does not include. */
export type HoldingLine = {
  /** Bars of the summed value, shaped like a coin's so `readLine` reads both. */
  bars: LiveBar[];
  /** What the INCLUDED coins cost. The level the line has to clear; 0 when any of them has no derivable cost. */
  cost: number;
  /** Coins left out because they have no live price at all, by name. */
  excluded: string[];
  /** Coins that will have a price but have not yet sent one. While any do, no line. */
  waiting: string[];
  /** Excluded coins whose range was answered with nothing to draw: gave up, or no trades. */
  unloaded: string[];
};

/** A coin's bars over one range. A seed that gave up has none: the socket's folded minutes are not the range. */
export function rangeBars(feed: LiveCoin | undefined, range: RangeKey): LiveBar[] {
  return feed && !feed.gaveUp?.[range] ? feed.series[range] : [];
}

/**
 * Why a range has no line, when the feed has an answer of its own to give;
 * undefined leaves the reason to the connection's status. Without this a coin
 * whose range could not be loaded reads as "waiting for the first live price",
 * and names nobody.
 */
export function noLineReason(
  range: RangeKey,
  who: { whole: HoldingLine | null; coin?: undefined } | { whole?: null; coin: { name: string; live?: LiveCoin } },
): string | undefined {
  if (who.whole) {
    const { bars, waiting, unloaded } = who.whole;
    if (bars.length || waiting.length || !unloaded.length) return undefined;
    return `${listNames(unloaded)} sent nothing to draw for ${CRYPTO_WAITING[range]}: it could not be loaded, or had no trades. Pick another range and back to try again`;
  }
  if (!who.coin?.live?.gaveUp?.[range]) return undefined;
  return `${who.coin.name}'s ${RANGE_LABEL[range]} range could not be loaded. Pick another range and back to try again`;
}

/** "A", "A and B", "A, B and C", "A, B, C and 27 more": thirty names in a sentence is a list, not a reason. */
export function listNames(list: string[], shown = 3): string {
  if (list.length <= 1) return list.join("");
  if (list.length > shown) return `${list.slice(0, shown).join(", ")} and ${list.length - shown} more`;
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/**
 * Every live coin's quantity at its price, summed, at each bar of one range.
 *
 * EACH POINT IS A FIGURE THAT COULD STAND ON ITS OWN, which decides three things:
 *
 * - A coin with no trade in a bar CARRIES its last price forward. An illiquid
 *   coin can go a quarter-hour without one and the feed sends no bar; its price
 *   did not become zero.
 * - The line STARTS at the first bar where every included coin has a price.
 *   Before that the sum would be some of the holding, drawn as all of it.
 * - A coin with NO live price at all — no pair, or the feed refused it — is
 *   left out and NAMED, and its cost leaves the comparison too. Three coins'
 *   value against four coins' cost reads as a loss the size of the fourth.
 *
 * A coin still WAITING for its first price is different: it will arrive, and a
 * line drawn without it would jump when it did — a move no market made. So
 * while any coin waits, there is no line, and the view says which.
 */
export function holdingLine(
  rows: CoinRow[], state: Record<string, LiveCoin>, range: RangeKey,
): HoldingLine {
  const included: Array<{ quantity: number; bars: LiveBar[] }> = [];
  const excluded: string[] = [];
  const waiting: string[] = [];
  const unloaded: string[] = [];
  let cost = 0;
  /* A coin carried at market has no cost to draw: the line's level is what was paid, and
     a partial level (the known coins') against the whole value would read as a gain. */
  let costUnknown = false;

  for (const r of rows) {
    const feed = r.pair ? state[r.pair] : undefined;
    if (!feed || feed.refused || r.quantity === undefined) { excluded.push(r.name); continue; }
    const bars = feed.series[range];
    /* UNANSWERED IS WAITING, whatever the socket has folded: bars from the
       minutes since the page opened would start the line there, under a label
       that says a day or a week. ANSWERED WITH NO BARS is no trades in this
       window — left out and named rather than waited for, since an illiquid
       coin can go a long while without a trade. A seed that gave up counts as
       answered, so one failing coin cannot hold the line back for ever, but it
       is left out and named even when the socket has folded bars into it: they
       start when the page opened, and would collapse the line to that. */
    if (!feed.seeded?.[range]) { waiting.push(r.name); continue; }
    if (feed.gaveUp?.[range] || !bars.length) { excluded.push(r.name); unloaded.push(r.name); continue; }
    included.push({ quantity: r.quantity, bars });
    cost += r.cost;
    if (r.costUnknown) costUnknown = true;
  }
  if (costUnknown) cost = 0;
  if (waiting.length || !included.length) return { bars: [], cost, excluded, waiting, unloaded };

  const starts = [...new Set(included.flatMap((c) => c.bars.map((b) => b.t)))].sort();
  const at = included.map((c) => new Map(c.bars.map((b) => [b.t, b])));
  const carried: Array<number | undefined> = included.map(() => undefined);

  const out: LiveBar[] = [];
  for (const t of starts) {
    let open = 0, close = 0, through = t, priced = true;
    included.forEach((c, i) => {
      const b = at[i]!.get(t);
      const o = b ? b.open : carried[i];
      const cl = b ? b.close : carried[i];
      if (b) { carried[i] = b.close; if (b.through > through) through = b.through; }
      if (o === undefined || cl === undefined) { priced = false; return; }
      open += c.quantity * o;
      close += c.quantity * cl;
    });
    if (priced) out.push({ t, open, close, through });
  }
  return { bars: out, cost, excluded, waiting, unloaded };
}
