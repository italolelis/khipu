/* ---------------------------------------------------------------------------
   THE TAX PACK'S OWN LOT LEDGERS (#47, ADR-0036). Pure: trades in, lots and
   disposals out, in the pack's currency.

   A SECOND LEDGER BESIDE `lib/lots.ts`, ON PURPOSE. The portfolio keeps one
   disposal order across every account (`DISPOSAL_ORDER`), because its question
   is "what did this instrument cost me". A tax authority asks a narrower one
   under its own rule: Germany matches first-in-first-out PER DEPOT (§20 Abs. 4
   Satz 7 EStG, as the banks apply it), so one security at two brokers is two
   queues, and the gain on a sale differs from the portfolio's whenever the two
   brokers' lots differ. Changing the portfolio's order to suit one country would
   give every other reader a German ledger; so the pack builds its own, under the
   matching its jurisdiction declares (`FormsPack.matching`), and the portfolio's
   is untouched.

   THE QUEUE IS ORDERED BY ACQUISITION DATE, not by arrival in the account. "The
   ones bought first are sold first" is about when they were bought; a lot that
   moved in from another of the reader's accounts keeps its date and its cost and
   takes its place in the queue by that date.

   SHARES MOVED IN KIND carry their lots only when the two legs pair UNAMBIGUOUSLY:
   the same security, the same quantity, accounts that differ, dates no more than
   `PAIR_WITHIN_DAYS` apart, and each leg the other's only candidate. Anything
   else is not guessed at. An arrival nothing pairs with becomes a lot whose cost
   is unknown, and a sale that consumes it is refused, naming the arrival, rather
   than costed at zero (which would read as pure gain for ever, `lib/lots.ts` §
   buildLots says the same of an uncosted acquisition).

   NO CLOCK, NO DATABASE. The caller hands in trades already restated for splits
   and converted at their own dates (ADR-0018; AGENTS.md: FX at the date of the
   trade, never today's), and an amount it could not convert arrives as null.
--------------------------------------------------------------------------- */

import type { DisposalMatching } from "./types";

/**
 * How far apart the two legs of a move between the reader's own accounts may be.
 *
 * A depot transfer between brokers is booked out by one and in by the other on
 * their own schedules, commonly days and sometimes weeks apart. A month is wide
 * enough for that and narrow enough that "the only candidate" still means
 * something; ambiguity inside it is refused, not resolved.
 */
export const PAIR_WITHIN_DAYS = 31;

/** Below this, a quantity is nothing left. As `lib/lots.ts` § EMPTY. */
const EMPTY = 1e-9;

/** One trade or share movement, as the ledger reads it. */
export type LedgerTrade = {
  accountId: string;
  securityId: string;
  date: string;
  /** Signed, positive in, negative out, restated in today's shares. */
  quantity: number;
  /** In the pack's currency, signed (negative when money left); null when it could not be converted. */
  amount: number | null;
  /**
   * What a unit that arrived for nothing is recognised as having cost, in total: a
   * Reward's value. NULL WHEN IT EXISTS AND COULD NOT BE CONVERTED, which is not the
   * same as absent: absent reads as a unit that arrived in kind and may be paired
   * with another account's departure, which would hand it a cost it never had.
   */
  basis?: number | null;
  /** Why a null `basis` could not be stated, naming the rate: "no exchange rate for USD on 2025-03-01". */
  basisGap?: string;
  movement: "trade" | "transfer" | null;
};

/** An acquisition still (partly) held. `lotId` is stable across partial sales and moves. */
export type TaxLot = {
  lotId: string;
  accountId: string;
  securityId: string;
  acquired: string;
  quantity: number;
  /** Per unit, in the pack's currency; null when nothing says what it cost. */
  unitCost: number | null;
  /** Why the cost is unknown, naming the event, when it is. */
  unknownCost?: string;
};

export type ConsumedLot = {
  lotId: string; acquired: string; quantity: number; unitCost: number | null;
  /** Why the cost is unknown, naming the event (#49: a rule that only needs some lots' costs reads it). */
  unknownCost?: string;
};

/** One sale, matched under the pack's order. */
export type TaxDisposal = {
  accountId: string;
  securityId: string;
  date: string;
  /** The units matched to lots. */
  quantity: number;
  /** For the matched units, in the pack's currency; null when the sale could not be converted. */
  proceeds: number | null;
  /** Null when any consumed lot's cost is unknown. */
  cost: number | null;
  consumed: ConsumedLot[];
  /** Set when no gain can be stated, naming why. */
  refused?: string;
  /** Units sold beyond everything on record in the queue (#49), present only when there were some. */
  short?: number;
};

/** A move between the reader's own accounts that carried its lots. */
export type PairedMove = { securityId: string; from: string; to: string; out: string; in: string; quantity: number };

export type TaxLedger = {
  disposals: TaxDisposal[];
  /** Every lot held at the end of each calendar year a trade touched, by year. */
  heldAtYearEnd: Map<number, TaxLot[]>;
  /** Units held in one queue at the end of a date. */
  heldOn(accountId: string, securityId: string, date: string): number;
  moves: PairedMove[];
  /** Arrivals in kind nothing paired with, each with the reason a sale of them will be refused. */
  unpairedArrivals: Array<{ accountId: string; securityId: string; date: string; quantity: number; reason: string }>;
};

const days = (a: string, b: string) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/** A movement with no money behind it, in or out, as `lib/lots.ts` reads one. */
function inKind(t: LedgerTrade): boolean {
  if (t.movement === "trade") return false;
  if (t.movement === "transfer") return true;
  return t.amount === 0 && t.basis === undefined;
}

/**
 * Pair the out-legs and in-legs of moves between the reader's own accounts.
 * Returns, per leg index, the index of its partner; a leg with no entry is unpaired.
 */
function pairMoves(trades: LedgerTrade[]): Map<number, number> {
  const outs: number[] = [], ins: number[] = [];
  trades.forEach((t, i) => {
    if (!inKind(t)) return;
    if (t.quantity < 0) outs.push(i);
    else if (t.quantity > 0 && t.basis === undefined) ins.push(i);
  });
  const fits = (o: number, n: number) => {
    const a = trades[o]!, b = trades[n]!;
    return a.securityId === b.securityId && a.accountId !== b.accountId
      && Math.abs(-a.quantity - b.quantity) <= EMPTY * Math.max(1, b.quantity)
      && days(a.date, b.date) <= PAIR_WITHIN_DAYS;
  };
  const pairs = new Map<number, number>();
  for (const n of ins) {
    const candidates = outs.filter((o) => fits(o, n));
    if (candidates.length !== 1) continue;
    const o = candidates[0]!;
    if (ins.filter((m) => fits(o, m)).length !== 1) continue;
    pairs.set(n, o);
    pairs.set(o, n);
  }
  return pairs;
}

/**
 * Build the ledger for every security the trades touch, under one matching.
 *
 * The caller's order breaks ties on a date, as in `lib/lots.ts` § buildLots: it
 * must hand trades in a defined order (date, then row id).
 */
export function buildTaxLedger(input: LedgerTrade[], matching: DisposalMatching): TaxLedger {
  if (matching.order !== "FIFO") {
    /* Only FIFO is built. A pack declaring another order gets no ledger rather
       than a FIFO one under another name. */
    throw new Error(`The ${matching.order} order is not built; only FIFO is.`);
  }
  const trades = input.map((t, i) => ({ t, i })).sort((a, b) => a.t.date.localeCompare(b.t.date) || a.i - b.i)
    .map((x) => x.t);
  const pairs = pairMoves(trades);
  const queueOf = (accountId: string, securityId: string) =>
    `${matching.scope === "ACCOUNT" ? accountId : "person"}|${securityId}`;

  const queues = new Map<string, TaxLot[]>();
  const timeline = new Map<string, Array<{ date: string; held: number }>>();
  const disposals: TaxDisposal[] = [];
  const moves: PairedMove[] = [];
  const unpairedArrivals: TaxLedger["unpairedArrivals"] = [];
  const heldAtYearEnd = new Map<number, TaxLot[]>();
  /* A paired move is applied once, at the later of its two legs: the units are
     not in the destination until they have left the origin. */
  const applied = new Set<number>();
  let seq = 0;

  const queue = (key: string) => {
    let q = queues.get(key);
    if (!q) { q = []; queues.set(key, q); }
    return q;
  };
  const record = (key: string, date: string) => {
    const held = queue(key).reduce((s, l) => s + l.quantity, 0);
    const line = timeline.get(key) ?? [];
    if (line.at(-1)?.date === date) line.at(-1)!.held = held; else line.push({ date, held });
    timeline.set(key, line);
  };
  /** Insert in acquisition order, after any lot acquired the same day. */
  const insert = (q: TaxLot[], lot: TaxLot) => {
    let at = q.length;
    while (at > 0 && q[at - 1]!.acquired > lot.acquired) at--;
    q.splice(at, 0, lot);
  };
  const take = (q: TaxLot[], wanted: number): { taken: TaxLot[]; short: number } => {
    let left = wanted;
    const taken: TaxLot[] = [];
    while (left > EMPTY && q.length) {
      const lot = q[0]!;
      const n = Math.min(left, lot.quantity);
      taken.push({ ...lot, quantity: n });
      lot.quantity -= n;
      left -= n;
      if (lot.quantity <= EMPTY) q.shift();
    }
    return { taken, short: Math.max(left, 0) };
  };
  const snapshotYear = (year: number) => {
    const lots = [...queues.values()].flat().filter((l) => l.quantity > EMPTY).map((l) => ({ ...l }));
    heldAtYearEnd.set(year, lots);
  };

  let year: number | null = null;
  for (let i = 0; i < trades.length; i++) {
    const t = trades[i]!;
    const y = Number(t.date.slice(0, 4));
    if (year !== null) for (let k = year; k < y; k++) snapshotYear(k);
    year = y;
    const key = queueOf(t.accountId, t.securityId);

    if (pairs.has(i)) {
      const j = pairs.get(i)!;
      const partner = trades[j]!;
      /* The later leg applies the move; the earlier only marks itself seen. */
      if (!applied.has(j)) { applied.add(i); continue; }
      const out = t.quantity < 0 ? t : partner;
      const into = t.quantity < 0 ? partner : t;
      const from = queueOf(out.accountId, out.securityId), to = queueOf(into.accountId, into.securityId);
      const { taken, short } = take(queue(from), -out.quantity);
      for (const lot of taken) insert(queue(to), { ...lot, accountId: into.accountId });
      if (short > EMPTY) {
        insert(queue(to), {
          lotId: `lot-${++seq}`, accountId: into.accountId, securityId: into.securityId, acquired: into.date,
          quantity: short, unitCost: null,
          unknownCost: `${short} units moved in on ${into.date} were more than the lots on record where they came from`,
        });
      }
      moves.push({ securityId: t.securityId, from: out.accountId, to: into.accountId, out: out.date, in: into.date, quantity: into.quantity });
      record(from, t.date);
      record(to, t.date);
      continue;
    }

    if (t.quantity > 0) {
      const basis = t.amount === 0 ? t.basis : undefined;
      let unitCost: number | null = null;
      let unknownCost: string | undefined;
      if (basis === null) unknownCost = t.basisGap ?? `the value received on ${t.date} could not be converted on its own date`;
      else if (basis !== undefined && basis > 0) unitCost = basis / t.quantity;
      else if (t.amount === null) unknownCost = `the purchase on ${t.date} could not be converted on its own date`;
      else if (t.amount < 0) unitCost = -t.amount / t.quantity;
      else if (inKind(t)) {
        unknownCost = `${t.quantity} units arrived on ${t.date} with no departure from another of your accounts to pair with`;
        unpairedArrivals.push({ accountId: t.accountId, securityId: t.securityId, date: t.date, quantity: t.quantity, reason: unknownCost });
      } else unknownCost = `the acquisition on ${t.date} has no cost to spread over it`;
      if (unitCost !== null && !Number.isFinite(unitCost)) { unitCost = null; unknownCost = `the unit cost on ${t.date} is not a number`; }
      insert(queue(key), {
        lotId: `lot-${++seq}`, accountId: t.accountId, securityId: t.securityId, acquired: t.date,
        quantity: t.quantity, unitCost, ...(unknownCost ? { unknownCost } : {}),
      });
      record(key, t.date);
      continue;
    }

    if (t.quantity < 0) {
      const { taken, short } = take(queue(key), -t.quantity);
      record(key, t.date);
      /* Units that left for nothing and paired with nothing: gone from this
         account, and not a sale (`lib/lots.ts` § transferred). */
      if (inKind(t)) continue;
      const matched = -t.quantity - short;
      if (matched <= EMPTY && short <= EMPTY) continue;
      const consumed = taken.map((l) => ({
        lotId: l.lotId, acquired: l.acquired, quantity: l.quantity, unitCost: l.unitCost,
        ...(l.unknownCost ? { unknownCost: l.unknownCost } : {}),
      }));
      const unknown = taken.find((l) => l.unitCost === null);
      const cost = unknown ? null : taken.reduce((s, l) => s + l.quantity * l.unitCost!, 0);
      const proceeds = t.amount === null ? null : t.amount * (matched / -t.quantity);
      const refused = short > EMPTY
        ? `the sale on ${t.date} of ${-t.quantity} units is more than the ${matched} on record in this account`
        : unknown ? `the sale on ${t.date} consumed units whose cost is not known: ${unknown.unknownCost}`
          : proceeds === null ? `the sale on ${t.date} could not be converted on its own date` : undefined;
      disposals.push({
        accountId: t.accountId, securityId: t.securityId, date: t.date, quantity: matched,
        proceeds, cost, consumed, ...(refused ? { refused } : {}), ...(short > EMPTY ? { short } : {}),
      });
    }
  }
  if (year !== null) snapshotYear(year);

  return {
    disposals, heldAtYearEnd, moves, unpairedArrivals,
    heldOn(accountId, securityId, date) {
      const line = timeline.get(queueOf(accountId, securityId)) ?? [];
      let held = 0;
      for (const p of line) { if (p.date > date) break; held = p.held; }
      return held;
    },
  };
}

/**
 * The lots held at the end of a year. A year after the last trade holds what the
 * last snapshot held; a year before the first holds nothing.
 */
export function lotsHeldAt(ledger: TaxLedger, year: number): TaxLot[] {
  if (ledger.heldAtYearEnd.has(year)) return ledger.heldAtYearEnd.get(year)!;
  const before = [...ledger.heldAtYearEnd.keys()].filter((y) => y < year).sort((a, b) => b - a)[0];
  return before === undefined ? [] : ledger.heldAtYearEnd.get(before)!;
}
