import { CLOSED, isinChangeLeg } from "@/lib/sources/positions";

/* ---------------------------------------------------------------------------
   An ISIN change is a continuation, and it is recognised by its two legs.

   A broker books a re-listing or a name change as shares out of the old ISIN and
   the same number into the new one, on the same day, as transfers. Read alone
   the out-leg is a position that left (so its payer reads "sold") and the in-leg
   is shares nobody paid for (so it has no cost). Read together they are one
   position that kept its owner and changed its identifier.

   A PAIR NEEDS EVIDENCE THAT IT IS ONE EVENT, and an equal quantity is not any.
   A spin-off and a delivery are transfers too, so ten shares out of one
   instrument and ten into another on one day can be two unrelated rows — and a
   cost put on the wrong security, or a payer's history joined to another's, is
   worse than a cost left unknown. What the stored rows carry is the label the
   adapter wrote on each leg (`ISIN_CHANGE_OUT` and `ISIN_CHANGE_IN` in
   `sources/positions.ts`, the one copy the depot rebuild reads back as well). No
   broker row here shares a reference or a movement type that says "one event"
   — both legs are plain transfers — so the label is the structural signal, and
   an adapter that can pair its own legs writes it rather than this guessing.

   A LABEL IS A CLAIM, AND THE POSITIONS CHECK IT. Degiro writes it from a day and
   a quantity (`isIsinChange`), so it cannot tell a spin-off delivered beside an
   unrelated transfer out of a parent that stays held. A real change closes the old
   position and opens the new one: the out-leg takes the old instrument to nothing
   in that account, and the new instrument held nothing before the day. A parent
   still held afterwards, or a successor already held, is a refused pair — the cost
   stays unknown rather than moving to shares nobody renamed. A history that starts
   mid-life can only understate what was held, so it never makes a parent look held.

   DELIBERATELY NARROW. Both legs labelled, same account, same day, both
   `transfer`, opposite signs, the same quantity, two DIFFERENT instruments, and
   UNIQUE: two changes of one size on one day are refused, as the depot rebuild
   refuses them, because pairing them would be a coin toss. A transfer to another
   broker is the same instrument on two accounts, and a merger at a ratio
   changes the quantity; neither is recognised here, because guessing a
   continuation wrongly would project a dividend for a position that is gone —
   the failure this exists to fix, in the other direction. A change it does not
   recognise keeps behaving as before.

   THE PAIR IS RETURNED AS THE TWO ROWS THEMSELVES, not as an account, a day and
   an instrument to be searched for again: a sale of the old instrument on the
   same day matches that search too, and was taken for the change.

   PURE: legs in, changes out. No database, so a client bundle may import it.
--------------------------------------------------------------------------- */

export type ShareLeg = {
  date: string;
  accountId: string;
  securityId: string;
  /** Signed: negative out of the old instrument, positive into the new one. */
  quantity: number;
  /** `quantity` as the broker booked it, when the caller has restated `quantity` for splits. */
  booked?: number;
  movement?: "trade" | "transfer" | null;
  /** What the row says it is. The evidence of a change is read from here. */
  description?: string | null;
};

/** Two quantities are the same number of shares when they agree to this fraction. */
const SAME_QUANTITY = 1e-6;

/**
 * One paired change: `quantity` shares left `from` and arrived in `to`, on `date`, in
 * `accountId`. `out` and `in` are the exact legs it was made of.
 */
export type IsinChange<L extends ShareLeg = ShareLeg> = {
  date: string; accountId: string; from: string; to: string; quantity: number;
  out: L; in: L;
};

/** Every paired change in the legs, in the order the days are met. */
export function isinChanges<L extends ShareLeg>(legs: readonly L[]): IsinChange<L>[] {
  const days = new Map<string, L[]>();
  for (const l of legs) {
    if (l.movement !== "transfer" || l.quantity === 0) continue;
    // The label has to agree with the sign: a leg that says "out" and adds shares is no leg.
    const says = isinChangeLeg(l.description ?? "");
    if (says !== (l.quantity < 0 ? "out" : "in")) continue;
    const key = `${l.accountId}\u0000${l.date}`;
    days.set(key, [...(days.get(key) ?? []), l]);
  }

  /* WHAT EACH INSTRUMENT HELD, per account, from every leg given (trades and
     transfers alike). Raw sums of the quantities as handed in: the caller restates
     them for splits or does not, and a closed position is closed either way. */
  const held = new Map<string, Array<{ date: string; quantity: number }>>();
  for (const l of legs) {
    const key = `${l.accountId}\u0000${l.securityId}`;
    held.set(key, [...(held.get(key) ?? []), { date: l.date, quantity: l.quantity }]);
  }
  const heldAt = (l: ShareLeg, upTo: (date: string) => boolean) =>
    (held.get(`${l.accountId}\u0000${l.securityId}`) ?? [])
      .filter((h) => upTo(h.date)).reduce((n, h) => n + h.quantity, 0);
  const isRename = (out: ShareLeg, into: ShareLeg) =>
    heldAt(out, (d) => d <= out.date) <= CLOSED && heldAt(into, (d) => d < into.date) <= CLOSED;

  /* THE SIZE IS WHAT THE BROKER BOOKED. A split after the change belongs to one of the
     two identifiers, so restated legs of one event can differ by its ratio. */
  const size = (l: ShareLeg) => l.booked ?? l.quantity;
  const sameSize = (a: ShareLeg, b: ShareLeg) =>
    a.securityId !== b.securityId
    && Math.abs(size(a) + size(b)) <= SAME_QUANTITY * Math.abs(size(a));

  const changes: IsinChange<L>[] = [];
  for (const day of days.values()) {
    const outs = day.filter((l) => l.quantity < 0);
    const ins = day.filter((l) => l.quantity > 0);
    for (const out of outs) {
      // UNIQUE BOTH WAYS: one partner for this leg, and this leg the one partner of that.
      const mates = ins.filter((l) => sameSize(out, l));
      if (mates.length !== 1) continue;
      const mate = mates[0]!;
      if (outs.filter((l) => sameSize(l, mate)).length !== 1) continue;
      if (!isRename(out, mate)) continue;
      changes.push({
        date: out.date, accountId: out.accountId, from: out.securityId, to: mate.securityId,
        quantity: -out.quantity, out, in: mate,
      });
    }
  }
  return changes;
}

/** `old instrument → the instrument that replaced it`, for every paired change. */
export function isinSuccessors(legs: readonly ShareLeg[]): Map<string, string> {
  return new Map(isinChanges(legs).map((c) => [c.from, c.to]));
}

/** Where a position ended up after every change that followed: the last instrument in its chain. */
export function finalSecurity(id: string, successor: ReadonlyMap<string, string>): string {
  const seen = new Set<string>();
  let at = id;
  // A cycle (A to B, then B back to A) would otherwise never end.
  while (successor.has(at) && !seen.has(at)) { seen.add(at); at = successor.get(at)!; }
  return at;
}
