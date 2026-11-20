# 18. Splits come from the price feed, never from a Statement

Date: 2026-11-08

Status: Accepted. Settled in a grilling session while designing the Degiro adapter.

## Context

Khipu already learns about splits from the price feed. `performance.ts` reads
`priceSplits` and multiplies every fill dated before a split by its ratio, so a
buy of 3 shares before a 3-for-1 split counts as 9.

Degiro's Transactions export also records each split. It shows up as a pair of rows
with no Order ID on the split date: the old quantity sold at the old price, then
the new quantity bought at the new price, with the cash netting to zero. Other
brokers' exports may do the same.

If a split reaches Khipu from both places, it gets applied twice, and the result
depends on which reader is asked:

- **The performance reader** restates the earlier buy to 9, then adds the pair
  (−3 + 9) and gets 15.
- **Derived holdings** (`positions.ts`) summed raw quantities and never restated.
  They got 3 − 3 + 9 = 9, which was right, but only because the Statement's rows
  were there. Without those rows they got 3.

Whichever way the adapter goes, one of the two readers is wrong.

## Decision

**The price feed is the only source of split truth.** An adapter recognises a
split pair in a Statement (same Security, same day, no order, quantities of
opposite sign in a whole-number ratio, cash netting to zero), drops it, and names
it in a warning. It never emits the pair as transactions.

Other Corporate actions are not affected. An ISIN change or a spin-off is not
something the price feed reports, so the Statement's rows for those are imported
with `movement: "transfer"`.

Rejected alternatives:

- **Let the Statement win for the Securities it reports.** This would give
  `performance.ts` a per-source exception to skip provider splits. Two sources of
  truth, decided Security by Security, is the arrangement this ADR exists to
  remove.
- **Emit the rows as they are.** Holdings come out right and returns come out
  silently wrong, a figure that is several times too large with nothing on screen
  to say so.

## Consequences

- `positions.ts` restates from `priceSplits` the way `performance.ts` does, through
  the one function they share (`src/lib/splits.ts`): only splits dated after a
  fill restate it, and the restatement multiplies shares, never cost. This applies
  to every source with `holdings: "derives"`, not only Degiro. The importer's
  rebuild passes each stored movement's factor, so a Statement that also carried
  its own split rows would be restated twice, which is why an adapter drops them.
- A split the price feed does not know about is not applied at all, which makes
  the position too small. Nothing in Khipu catches this automatically.
  `reconcilePositions()` cannot: for a source with `holdings: "derives"` both
  sides of its comparison are built from the same trades with the same split
  factors, so they agree whatever the split. The check is the adapter's warning.
- An adapter that drops a split pair says so in its warning, naming the
  Security, the ratio and the date, so a reader can see where the rows went and
  compare them with the splits the price feed knows.
- A Source that books a split as a delivery of the extra shares, rather than as
  a pair or not at all, is restated on top of that delivery: 3 × 3 + 6 reads 15,
  not 9. `performance.ts` already did this before this decision, so such a
  Source's returns were already wrong. Its adapter must recognise the delivery
  and drop it, as Degiro's drops its pair. Trade Republic has not been checked
  against an export that holds a split.
- **Trading 212 books a split as an ordinary SELL and BUY** of one instrument on
  one day at equal cash, with quantities in a whole-number ratio. Its adapter drops
  the pair and names it, by the same shape test (`pairSplitLegs` in
  `src/lib/splits.ts`) that the readers use for a pair ALREADY STORED: the value
  curve, the lots, the reconciliation and a derived depot's rebuild leave it out,
  but only when the price feed has a split on that day with that ratio. Without the
  feed's agreement an equal-cash same-day round trip is real trading and stays.
  Nothing stored is deleted.
