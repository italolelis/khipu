# 19. A cost Khipu cannot derive is unknown, never zero

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality fixes on
the Degiro, Trading 212 and ING imports.

## Context

Some shares reach Khipu with no purchase behind them. An ISIN change books the
old identifier out and the new one in, and the in leg carries no price. A
spin-off delivers shares nobody paid for directly. An airdrop does the same. The
history in the export has no cost for any of them.

The importer recorded that as a cost of `0`, and the portfolio read `0` as a
real cost. Measured against nothing, the whole market value of the position
counted as gain. Found in testing: one ISIN change turned a long-held position into
an apparent gain equal to its full value. The figure was confident, it looked
like every other gain on the page, and it was the value of the position rather
than anything it had earned.

A partly known cost had the same problem in a quieter form. If an unpaired
migration is followed by a real purchase, the derived cost holds that purchase
alone, so it looks complete but covers only part of the shares.

## Decision

**A position with shares and a cost Khipu cannot derive has an UNKNOWN cost. It
is left out of the aggregate gain and named, never counted at zero.**

- `isCostUnknown` (`src/lib/portfolio.ts`) is the one test: shares above zero
  and a cost of zero or less.
- The aggregate gain is measured over the known-cost positions only. The ones
  it leaves out are listed in `gainExcludes`, and every surface that shows the
  gain names them: the page notice, the API figure (marked derived, with the
  exclusion) and the model's brief.
- The pricing check that decides whether a gain may be stated at all runs over
  the known-cost subset. An unpriced cost-unknown position therefore does not
  withhold the gain from everything else.
- A derived position whose cost is only partly known is stored as wholly
  unknown (`toHolding` in `src/lib/sources/positions.ts`). A partial basis
  would look complete.
- An ISIN change hands its cost from the old identifier to the new one, but
  only when the two legs are unambiguous: one out leg and one in leg, in one
  account, on one day, with the same raw quantity. An ambiguous or lone leg is
  not paired. A cost on the wrong Security is worse than a cost marked unknown.

**Unknown is stored as `0`, not as `null`.** The sentinel is the existing
convention for `costBasis`. A nullable column would mean a migration on both
dialects and a change to every caller of `costOf`, and buys only one thing,
which is telling a true nil basis apart from an unknown one.

Rejected alternatives:

- **Count the cost at zero.** This is the defect itself: market value reported
  as gain.
- **Withhold the whole portfolio's gain** whenever any position's cost is
  unknown. One unpairable corporate action would blank the headline figure for
  good, with a re-import as the only fix, and a person with spin-offs would
  never see a gain at all.
- **Guess the pairing** when more than one leg could match. This gives a
  plausible basis on what may be the wrong Security, with nothing on screen to
  betray it.
- **A nullable `costBasis`.** Cleaner in principle. Not chosen for the cost
  above, while no Source delivers a real nil basis.

## Consequences

- A position that truly cost nothing (bonus shares, a gift at nil basis) reads
  as cost-unknown and drops out of the gain. This errs the safe way: the
  position is named, not inflated. **Revisit the sentinel when a Source reports
  a real nil basis.** That is the point where `null` starts paying for its
  migration.
- The aggregate gain is a gain over a stated subset, not over the whole
  portfolio, and it must always say so while `gainExcludes` is non-empty. A
  surface that shows the gain without naming the exclusions is a bug.
- This is the Position-level face of a **Refused trade** of the "arrived with no
  cost" kind. The ledger refuses to invent a basis for the units, and the
  portfolio refuses to invent a gain for the position.
- The gain is cost against value, where cost is net cash invested. It includes
  gains already realised on partial sells, and the page says so.
- Any adapter that delivers shares without a purchase (a transfer in, a
  corporate action) gets this behaviour without doing anything, and gets a
  pairing only if it writes the ISIN-change descriptions that
  `isinChangeLeg` reads back.
