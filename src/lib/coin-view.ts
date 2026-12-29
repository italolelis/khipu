import { costOf, isCostUnknown } from "@/lib/portfolio";
import { coinOf } from "@/lib/prices/kraken-live";
import { sumLive, type LiveAnswer, type LivePosition } from "@/lib/prices/yahoo-live";
import { CRYPTO_WAITING, type RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   What is held, and what it is worth NOW — one row per coin.

   ONE TABLE, NOT TWO. The Crypto reading had a holdings table valued at the
   last price sync and, above it, a live table valued at the feed. Two tables
   for one set of coins is two answers to "what is it worth", a screen apart
   and minutes apart, and a reader has to work out which is current. So the
   holding and the market are one row: what you have, what it cost, and what
   it is worth at the live price — and the synced figure appears only where
   there IS no live price, marked as such.

   EVERY VALUE SAYS WHICH PRICE IT USED. `basis` is `live`, `synced` or `manual`
   (`mixed` for one coin at two accounts, part each), and the view names all but
   the first. Same discipline as a balance being
   `reported` or `derived`: a figure the app had to fall back for says so.

   THE TOTAL FOLLOWS THE PORTFOLIO'S WITHHOLDING RULE. A value total only when
   every coin has a value, and a gain only when there is also a cost base to
   measure against — a part-priced total against a full cost base is simply a
   wrong number. `analysePortfolio` argues it; this is the same rule over the
   coins alone, and so is the one for an unknown cost (`isCostUnknown`): such a
   coin stays in the value, leaves the gain and is named.

   THE PRICES ARE THE SERVER'S. It answers for securities and coins in one
   `LiveAnswer`; this reads the `coin:` items of it, and what it left out with
   its reason. AN ANSWER FOR ANOTHER RANGE IS NOT READ: its change and line
   would be drawn under this range's label.

   NO NETWORK AND NO REACT. Positions and an answer in, rows out, so the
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
  marketValueSource?: string | null;
};

export type Basis = "live" | "synced" | "manual" | "mixed";

export type CoinRow = {
  /** Stable across renders: the security, or the name for a position without one. */
  key: string;
  name: string;
  /** The coin's ticker, or null for anything that is not a `coin:` security. */
  ticker: string | null;
  quantity?: number;
  cost: number;
  /** Some account holds it at no recorded cost, so `cost` is not what was paid. */
  costUnknown: boolean;
  /** Cost over quantity. Absent without a quantity or a known cost. */
  avgCost?: number;
  /**
   * The Server's Day: the newest price, when it was READ (a coin's last point
   * is the read time, not a trade), the change from where the Day began, and
   * the line.
   */
  live: { last: number; at: string; change?: number; points: LivePosition["points"] } | null;
  /** Live where there is a live price; the last sync's or the hand-entered value otherwise; absent if neither. */
  value?: { amount: number; basis: Basis };
  /** Against `cost`, on the same basis as `value`. Absent with no value or no known cost base. */
  gain?: { amount: number; pct: number; basis: Basis };
  /** Why there is no live price, in the Server's words. */
  excluded?: string;
};

/** The Server's line for one row, if this answer is for this range and priced it as a coin. */
function itemOf(key: string, answer: LiveAnswer | null, range: RangeKey): LivePosition | undefined {
  if (answer?.range !== range || !coinOf(key)) return undefined;
  return answer.holdings.find((h) => h.key === key && h.points.length);
}

const reasonFor = (answer: LiveAnswer, key: string) => answer.excluded.find((e) => e.key === key)?.reason;

/** What a value that is not live rests on: the last sync, the reader's hand, or both. */
function unsyncedBasis(ps: CoinPosition[]): Basis {
  const manual = ps.filter((p) => p.marketValueSource === "manual").length;
  return !manual ? "synced" : manual === ps.length ? "manual" : "mixed";
}

/**
 * Group positions per coin and price each one at the best price on hand.
 *
 * ONE ROW PER SECURITY. A Holding is per ACCOUNT, so the same coin at two
 * custody accounts is two positions — the old table listed BTC twice, which
 * read as two different coins. The lots list collapsed the same duplicate.
 *
 * Ordered largest first, by the value shown; a row with no value at the end.
 */
export function coinRows(positions: CoinPosition[], day: LiveAnswer | null): CoinRow[] {
  const groups = new Map<string, CoinPosition[]>();
  for (const p of positions) {
    const key = p.securityId ?? `name:${p.name}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  const rows = [...groups].map(([key, ps]): CoinRow => {
    const ticker = coinOf(ps[0]!.securityId);
    const known = ps.every((p) => p.shares != null && Number.isFinite(p.shares));
    const quantity = known ? ps.reduce((s, p) => s + p.shares!, 0) : undefined;
    const cost = ps.reduce((s, p) => s + costOf(p), 0);
    const costUnknown = ps.some(isCostUnknown);

    const item = itemOf(key, day, "day");
    const line = item ? readChange(item.points.map((p) => ({ t: p.t, value: p.price })), item.previous?.price) : null;
    const live = item && line ? { last: line.last, at: line.at, change: line.change, points: item.points } : null;

    /* LIVE ONLY WITH A QUANTITY, because the live figure is quantity times
       price. Otherwise the sync's own figure — and only if EVERY position in
       the group was priced, or the sum is part market value, part cost. */
    const value = live && quantity !== undefined
      ? { amount: quantity * live.last, basis: "live" as const }
      : ps.every((p) => p.priced && p.marketValue != null)
        ? { amount: ps.reduce((s, p) => s + p.marketValue!, 0), basis: unsyncedBasis(ps) }
        : undefined;

    return {
      key, name: ticker ?? ps[0]!.name, ticker, quantity, cost, costUnknown,
      avgCost: quantity && !costUnknown ? cost / quantity : undefined,
      live, value,
      excluded: day?.range === "day" ? reasonFor(day, key) : undefined,
      gain: value && cost > 0 && !costUnknown
        ? { amount: value.amount - cost, pct: (value.amount / cost - 1) * 100, basis: value.basis }
        : undefined,
    };
  });

  return rows.sort((a, b) => (b.value?.amount ?? -1) - (a.value?.amount ?? -1) || a.name.localeCompare(b.name));
}

export type CoinTotals = {
  /** Paid for the coins whose cost is known. */
  cost: number;
  /** Coins in the value and left out of `cost` and `gain`: their cost is unknown. */
  gainExcludes: string[];
  /** Absent with a reason when any coin has no value at all. */
  value?: { amount: number; basis: Basis };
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
  const known = rows.filter((r) => !r.costUnknown);
  const cost = known.reduce((s, r) => s + r.cost, 0);
  const gainExcludes = rows.filter((r) => r.costUnknown).map((r) => r.name);
  const missing = rows.filter((r) => !r.value);
  if (missing.length) {
    return {
      cost, gainExcludes,
      withheld: `${missing.length} ${missing.length === 1 ? "coin has" : "coins have"} no price yet`,
    };
  }
  const amount = rows.reduce((s, r) => s + r.value!.amount, 0);
  const bases = new Set(rows.map((r) => r.value!.basis));
  const basis: Basis = bases.size === 1 ? [...bases][0]! : "mixed";
  const measured = known.reduce((s, r) => s + r.value!.amount, 0);
  return {
    cost, gainExcludes,
    value: { amount, basis },
    gain: cost > 0 ? { amount: measured - cost, pct: (measured / cost - 1) * 100 } : undefined,
  };
}

/**
 * What these rows' values rest on besides live prices, in words, or undefined
 * when all are live. `sync` is how the caller words the last sync.
 */
export function basisNote(rows: CoinRow[], sync = "at last sync"): string | undefined {
  const bases = new Set(rows.flatMap((r) => (r.value ? [r.value.basis] : [])));
  const split = bases.has("mixed");
  const synced = split || bases.has("synced"), manual = split || bases.has("manual");
  if (synced && manual) return `partly ${sync}, partly valued by hand`;
  const only = synced ? sync : manual ? "valued by hand" : undefined;
  return only && bases.has("live") ? `partly ${only}` : only;
}

/** A charted line: the summed holding's value, or one coin's price. */
export type ChartLine = {
  points: Array<{ t: string; value: number }>;
  /** Where the range began, in the line's own unit. Absent when the Server gave none. */
  previous?: number;
  /** The level the line has to clear: what the coins ON it cost, or one coin's average. 0 when not known. */
  cost: number;
  /** Coins left off, each with the Server's reason. */
  excluded: Array<{ name: string; reason: string }>;
};

const NOT_READ = "no live price";

const leftOff = (rows: CoinRow[], answer: LiveAnswer | null, range: RangeKey) =>
  answer?.range !== range ? [] : rows.filter((r) => !itemOf(r.key, answer, range)).map((r) => ({
    name: r.name, reason: reasonFor(answer, r.key) ?? NOT_READ,
  }));

/**
 * Every priced coin's quantity at its price, summed. `sumLive` decides what an
 * instant may total: none before every coin on the line has a price, since a
 * coin's opening price did not exist before its first point.
 *
 * THE COST LEAVES WITH THE COIN. Three coins' value against four coins' cost
 * reads as a loss the size of the fourth.
 */
export function holdingLine(rows: CoinRow[], answer: LiveAnswer | null, range: RangeKey): ChartLine {
  const on = rows.flatMap((r) => {
    const item = itemOf(r.key, answer, range);
    return item ? [{ row: r, item }] : [];
  });
  const total = sumLive(on.map((o) => o.item));
  return {
    points: on.length ? total.points : [],
    previous: on.length ? total.previous : undefined,
    cost: on.some((o) => o.row.costUnknown) ? 0 : on.reduce((s, o) => s + o.row.cost, 0),
    excluded: leftOff(rows, answer, range),
  };
}

/** One coin's price over the range, against its average cost. */
export function coinLine(row: CoinRow, answer: LiveAnswer | null, range: RangeKey): ChartLine {
  const item = itemOf(row.key, answer, range);
  return {
    points: item?.points.map((p) => ({ t: p.t, value: p.price })) ?? [],
    previous: item?.previous?.price,
    cost: row.avgCost ?? 0,
    excluded: leftOff([row], answer, range),
  };
}

/** Where a line ends, when that was read, and how far it is from where the range began. */
export function readChange(points: ChartLine["points"], previous: number | undefined):
  { last: number; at: string; change?: number } | null {
  const end = points.at(-1);
  if (!end) return null;
  return {
    last: end.value, at: end.t,
    change: previous !== undefined && previous > 0 ? (end.value / previous - 1) * 100 : undefined,
  };
}

/**
 * Why there is no line, or undefined when there is one. The Server's own reason
 * where it gave one: a coin filed under "waiting" for ever names nobody.
 */
export function noLineReason(
  range: RangeKey, line: ChartLine, answer: LiveAnswer | null, error: string | null,
): string | undefined {
  if (line.points.length) return undefined;
  if (answer?.range !== range) {
    return error ? "the price feed is unavailable" : `waiting for ${CRYPTO_WAITING[range]}`;
  }
  const names = listNames(line.excluded.map((e) => e.name));
  const reasons = new Set(line.excluded.map((e) => e.reason));
  if (reasons.size === 1) return `${names}: ${[...reasons][0]}`;
  return names ? `${names} have no live price` : "no coin has a price in this range";
}

/** When the newest price on screen was read. */
export function readAt(rows: CoinRow[]): string | undefined {
  return rows.flatMap((r) => (r.live ? [r.live.at] : [])).sort().at(-1);
}

/** Where the figures stand: awaiting a first answer, checked, failing, or with no coin priced. */
export type FeedState = "loading" | "checked" | "error" | "empty";

export function feedState(rows: CoinRow[], answer: LiveAnswer | null, error: string | null): FeedState {
  return error ? "error" : !answer ? "loading" : readAt(rows) ? "checked" : "empty";
}

/** "A", "A and B", "A, B and C", "A, B, C and 27 more": thirty names in a sentence is a list, not a reason. */
export function listNames(list: string[], shown = 3): string {
  if (list.length <= 1) return list.join("");
  if (list.length > shown) return `${list.slice(0, shown).join(", ")} and ${list.length - shown} more`;
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}
