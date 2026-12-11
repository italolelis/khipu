/* ---------------------------------------------------------------------------
   What a sequence of share movements adds up to.

   ONE COPY, BECAUSE THERE ARE TWO CALLERS AND THEY MUST NOT DISAGREE. A CSV
   adapter accumulates positions from the rows of the file it was handed; the
   importer rebuilds the same positions from everything already stored for the
   account. If those two arrive at different numbers, the depot changes shape
   depending on which path last ran, and the difference is invisible — both
   look like a position list.

   The rule that makes them diverge if duplicated is the cost of a movement
   with no price and no cash behind it: a securities transfer out, or a leg of
   a share-class migration. Summing the amount column gets it wrong, because
   the amount is zero and the cost has to leave WITH the shares. That is one
   line of arithmetic, and it lives here.
--------------------------------------------------------------------------- */

import { ISIN } from "@/lib/security-id";

/**
 * One movement of shares, from a parsed row or a stored transaction.
 *
 * `amount` is SIGNED cash as the app stores it: negative when money left to
 * buy. Absent or zero means no money moved, which is a real and different
 * thing from money of zero — see `costOf`.
 */
export type PositionMove = {
  securityId: string;
  name?: string | null;
  assetClass?: string | null;
  quantity: number;
  pricePerShare?: number | null;
  amount?: number | null;
  /**
   * What a provider split since this movement multiplies its SHARES by (see
   * `lib/splits.ts`); absent is 1. It restates the share count and nothing
   * else: the cost is money, so it is taken from `quantity` as the source
   * wrote it, never from the restated figure.
   */
  splitFactor?: number;
  /**
   * Set on a leg of an ISIN change, so the cost can follow the shares. `where` is
   * what two legs must share to be partners — the account and the day, as one
   * string, because this file does not know what an account is. See `accumulate`.
   */
  isinChange?: { leg: "out" | "in"; where: string };
};

/**
 * How an ISIN change's two stored rows are worded, ONE COPY. The Degiro adapter
 * writes the description and the importer reads it back from the stored rows to
 * tell the legs from a spin-off (also a transfer in, with no partner); two
 * spellings of the same words would silently stop the cost following the shares.
 */
export const ISIN_CHANGE_OUT = "ISIN change, out of";
export const ISIN_CHANGE_IN = "ISIN change, into";

/** Which leg of an ISIN change a stored description is, if either. */
export function isinChangeLeg(description: string): "out" | "in" | undefined {
  if (description.startsWith(ISIN_CHANGE_OUT)) return "out";
  if (description.startsWith(ISIN_CHANGE_IN)) return "in";
  return undefined;
}

export type Position = {
  securityId: string;
  name: string;
  assetClass?: string | null;
  shares: number;
  cost: number;
  /**
   * True when shares arrived that this file cannot cost — no price, no cash.
   * The cost sits on the identifier the shares LEFT, and nothing here links
   * the two, so the position's basis is understated and must be said aloud
   * rather than reported as a number.
   */
  costUnknown: boolean;
};

/** Below this a position is closed, not held. Guards float dust from divisions. */
export const CLOSED = 0.0001;

/**
 * Fold movements into positions, in the order given.
 *
 * ORDER MATTERS, and only for one case: an outbound movement with no price
 * takes cost away at the position's running average, so it has to see the
 * buys that came before it. Callers pass rows in the order they happened —
 * file order for an adapter, date order for stored history.
 */
export function accumulate(moves: PositionMove[]): Map<string, Position> {
  const out = new Map<string, Position>();
  const { inOf, outOf } = pairIsinChanges(moves);
  /** Cost an out leg took away, by the index of the in leg it belongs to; absent when unknown. */
  const carried = new Map<number, number>();

  const fold = (m: PositionMove, at: number) => {
    if (!m.securityId || !m.quantity) return;
    const p = out.get(m.securityId) ?? {
      securityId: m.securityId, name: m.name || m.securityId,
      assetClass: m.assetClass, shares: 0, cost: 0, costUnknown: false,
    };
    // A later row may know a name the first one did not.
    if (m.name && p.name === p.securityId) p.name = m.name;
    if (m.assetClass && !p.assetClass) p.assetClass = m.assetClass;

    /* THE THREE CASES THE EXPORTS ACTUALLY PRODUCE.
     *
     * A priced row states its cost. A cash trade with no price column implies
     * it from the amount — signed, so a buy adds and a sell removes without
     * anyone having to re-derive which it was. A movement with NEITHER has to
     * take a rule, and the rule is that cost leaves with the shares at the
     * running average.
     *
     * `amount` is tested for truthiness deliberately: a share movement stores
     * a cash amount of exactly zero, and zero here means "no money moved",
     * not "money of zero". Treating it as a priced-at-nothing trade would zero
     * the cost of whatever it touched. */
    const shares = m.quantity * (m.splitFactor ?? 1);
    if (m.pricePerShare) p.cost += m.pricePerShare * m.quantity;
    else if (m.amount) p.cost += -m.amount;
    /* The running average is per RESTATED share, because `p.shares` is: so the
       share of cost that leaves is the restated quantity's. */
    else if (m.quantity < 0 && p.shares > CLOSED) {
      const leaves = (p.cost / p.shares) * shares;
      p.cost += leaves;
      /* AN ISIN CHANGE'S OUT LEG HANDS ITS COST TO THE IN LEG, unless the cost it
         took was itself unknown. */
      const partnerIn = inOf.get(at);
      /* ONLY A LEG THAT CLOSES THE OLD POSITION IS A CHANGE. The label was written from
         a day and a quantity, so a spin-off beside an unrelated transfer out of a parent
         that stays held carries the same label; handing the parent's basis on would
         put it on shares that were delivered, not renamed. Short of zero is fine and
         below it too: a history that starts mid-life can only understate what was held,
         so it never makes a parent look held. A same-day sale folded AFTER this leg is
         not seen, which refuses the pair, and a refused pair is an unknown cost. */
      if (partnerIn !== undefined && !p.costUnknown && p.shares + shares <= CLOSED) {
        carried.set(partnerIn, -leaves);
      }
    } else if (outOf.has(at)) {
      /* THE IN LEG OF A PAIRED ISIN CHANGE: the cost is whatever the out leg took
         with it, and nothing if it took none. An UNPAIRED leg falls through to
         "unknown" below, because a guess about which old identifier these shares
         came from is a confident wrong basis, and the old identifier is the only
         thing that knows what was paid. */
      const cost = carried.get(at);
      // And only into a position that did not exist: shares joining one already held
      // are not a renamed position, whatever the label says.
      if (cost === undefined || p.shares > CLOSED) p.costUnknown = true;
      else p.cost += cost;
    } else p.costUnknown = true;

    /* The exports ALREADY sign shares: negative on a sell. Applying a sign on
       top double-negates, which turns a closed position into a phantom holding
       of the same size — seen against a real export where a fully-sold
       position still showed shares. */
    p.shares += shares;
    out.set(m.securityId, p);
  };

  /* AN IN LEG IS FOLDED RIGHT AFTER ITS OUT LEG, whichever the caller listed first.
     Stored rows come back ordered by date and then by id, and an id is a digest, so
     the two legs of one day arrive in arbitrary order; the out leg has to see the
     cost before the in leg can be given it. */
  const done = new Set<number>();
  moves.forEach((m, i) => {
    if (done.has(i)) return;
    const first = outOf.get(i);
    if (first !== undefined && !done.has(first)) { fold(moves[first]!, first); done.add(first); }
    fold(m, i);
    done.add(i);
  });

  return out;
}

/**
 * Which legs of an ISIN change are partners. The cost belongs on the new
 * identifier, and the only evidence the two legs are one event is that they
 * share an account and a day and are the same size — so a pair is made ONLY when
 * that evidence is unique: one out leg and one in leg of one raw quantity in one
 * place. Two changes of one size on one day would pair by a coin toss, and a
 * cost on the wrong security is worse than a cost marked unknown.
 *
 * ON RAW QUANTITIES, before any split restatement: a provider split since that
 * day restates each identifier by its own factor, and the legs of one event would
 * stop matching.
 */
function pairIsinChanges(moves: PositionMove[]) {
  const groups = new Map<string, { outs: number[]; ins: number[] }>();
  moves.forEach((m, i) => {
    if (!m.isinChange || !m.securityId || !m.quantity) return;
    const key = `${m.isinChange.where}|${Math.abs(m.quantity).toFixed(6)}`;
    const g = groups.get(key) ?? { outs: [], ins: [] };
    // The sign must agree with the label: a leg that says "out" and adds shares is no leg.
    if (m.isinChange.leg === "out" && m.quantity < 0) g.outs.push(i);
    else if (m.isinChange.leg === "in" && m.quantity > 0) g.ins.push(i);
    groups.set(key, g);
  });
  const inOf = new Map<number, number>();
  const outOf = new Map<number, number>();
  for (const { outs, ins } of groups.values()) {
    if (outs.length !== 1 || ins.length !== 1) continue;
    if (moves[outs[0]!]!.securityId === moves[ins[0]!]!.securityId) continue;
    inOf.set(outs[0]!, ins[0]!);
    outOf.set(ins[0]!, outs[0]!);
  }
  return { inOf, outOf };
}

/** The ones that are still held. A closed position is not a holding of zero. */
export const held = (positions: Map<string, Position>): Position[] =>
  [...positions.values()].filter((p) => p.shares > CLOSED);

/** And the ones this run closed, which is worth telling the reader about. */
export const closed = (positions: Map<string, Position>): Position[] =>
  [...positions.values()].filter((p) => Math.abs(p.shares) <= CLOSED);

/** What the app calls a security it can price. Anything else is a local name. `lib/security-id.ts` owns the pattern. */
export { ISIN };

/**
 * A position as the importer stores one.
 *
 * SHARED, BECAUSE THE FOLD ALREADY WAS and leaving the projection behind
 * missed the point: the two copies of this had already drifted apart on the
 * asset-class line before either was a week old.
 */
export function toHolding(p: Position, accountExternalId: string, assetClass?: string) {
  // Zero is the stored unknown-cost convention; a partial basis would look complete.
  const cost = p.costUnknown ? 0 : Math.round(p.cost * 100) / 100;
  return {
    accountExternalId,
    name: p.name,
    // The export carries a symbol, which is often but not always an ISIN — do
    // not pretend otherwise.
    isin: ISIN.test(p.securityId) ? p.securityId : undefined,
    value: cost,
    shares: Math.round(p.shares * 1e6) / 1e6,
    costBasis: cost,
    assetClass: assetClass ?? p.assetClass ?? "unknown",
  };
}
