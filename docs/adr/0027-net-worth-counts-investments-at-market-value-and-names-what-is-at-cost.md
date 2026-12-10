# 27. Net worth counts investments at market value, and names every Position held At cost

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality branch.
Records `2dab3a7` and the implemented hand-entered zero correction.

## Context

Net worth and assets summed each Holding's `value`, which is cost basis. A
portfolio that had risen therefore read lower than the broker's own figure, by
the whole unrealised gain, and a portfolio that had fallen read higher.
`investmentsMarketValue` existed, but it is withheld while any one Position is
unpriced. That is correct for a return, which compares a part-priced total
against a full cost base. It cannot carry a balance sheet, though, because a
single unpriced fund would blank the whole net worth.

## Decision

**Net worth counts the Investments value: each Position at market value when it
has a price, At cost when it has none, plus the cash a broker holds. The figure
always says whether its basis is Market or Mixed, and names every Position held
At cost.**

- **Per Position, not all or nothing.** One missing price moves one Position to
  cost, not the whole total.
- **Has a price** means a positive market value from a price provider, or ANY
  market value the reader entered by hand, zero included. A provider writes zero
  when it has no quote (amended 2026-12-09: the sync no longer does. It writes
  nothing from a close of zero or less, and keeps a sub-cent value instead of
  rounding it to a zero that would read as no quote. A zero or negative provider
  value an OLDER sync stored is left as stored and still reads as no price, so
  the position is held at cost until a positive close replaces it. Nothing is
  cleared: a stored valuation is evidence, and the sync cannot tell which close
  made it). A reader writes zero when a holding is worthless, and a
  manual figure outranks a computed one. `analysePortfolio` applies the same
  rule, so the Net worth and Portfolio pages agree on which Positions are priced.
- **Funded pension holdings follow the same rule**, because `assets` is built
  from them too.
- **The wire gains `investments_value` and `investments_basis`
  (`MARKET` | `MIXED`).** `investments` stays cost, as `investments_cost_basis`
  describes it. `value` is cost and `marketValue` is market, and they are never
  conflated.
- **A provider price older than `STALE_PRICE_DAYS` (5 calendar days) is named on
  the page, and the hero is dated by its oldest price.** Five calendar days
  covers a weekend and a two-day holiday. A hand-entered valuation is never
  flagged stale, because nothing restamps it, so the warning could never clear.

Rejected alternatives:

- **Keep cost.** It is legible, but wrong by the whole unrealised gain or loss,
  and it disagrees with the one figure every reader checks it against.
- **Withhold net worth until every Position is priced.** This would be correct
  for a return. For a balance it is too strict: one delisted fund would hide the
  reader's entire wealth, when that one Position could simply be named.
- **Call cost a "floor".** Nothing bounds the figure from below: a Position that
  fell counts below what was paid. The word would teach a reader to distrust a
  correct loss.
- **Treat every zero as unpriced**, as `2dab3a7` does. A Position the reader
  wrote off would count at its full cost, which shows money that is gone.

## Consequences

- Net worth and assets move by every unrealised gain or loss, for every user, on
  upgrade. The advice brief, the composition chart, the overview line and the MCP
  tool's description move with them.
- **Release: MINOR, not breaking.** Nothing on the wire is removed or renamed, and
  two fields are added. `net` and `assets` change meaning, so the OpenAPI
  description of each gets a dated line saying the basis changed, and the notes
  lead with the corrected figure: who should re-read a net worth they compared
  against their broker's.
- Implemented: hand-entered zero, the dated OpenAPI descriptions, and At cost wording.
