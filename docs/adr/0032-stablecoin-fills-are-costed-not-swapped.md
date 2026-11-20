# 32. Stablecoin fills are costed, not swapped

Date: 2026-11-08

Status: Accepted. Built first in the Binance Route.

## Context

Kraken's mapping skips every coin-for-coin trade (`src/lib/sources/kraken/map.ts`,
"NO FIAT LEG MEANS NO PRICE ANYBODY RECORDED"). On Kraken that loses little: most
trades there are against a fiat currency.

On Binance most trades are against USDT or USDC. Skipping them as swaps would leave
nearly every coin unexplained, held at market value with no cost basis, on the one
exchange where the trade history is the most complete.

The glossary already converts a Stablecoin quote as US dollars for pricing, and
states what that costs: a depeg is invisible.

## Decision

**A fill against USDT or USDC is costed at the `quoteQty` the exchange recorded,
converted as US dollars at the FX rate of the trade's day.** It is recorded as two
Transactions, as the glossary records any swap: one disposing the stablecoin, closing
its Lots, and one acquiring the coin. The price comes from the data. Nothing is
inferred.

**A fill against any other coin (BTC, BNB, ETH) stays a skipped swap.** No money price
was recorded for it, and the coin it disposed is then reported as unexplained rather
than costed.

## Considered options

- **Skip every non-fiat trade, as Kraken does.** It is consistent and safe, but on
  Binance it means almost no coin has a cost basis. That leaves the gain figure blank
  where the data could state it.
- **Value both legs of every swap at that day's close.** This works for any pair, but
  it replaces a recorded price with an estimate, and the estimate is wrong by the
  day's range.

## Consequences

Binance and Kraken now treat a USDT trade differently. That is deliberate. Making
Kraken match is a separate decision. A Kraken account trading against USDT gains the
most from it.

A depeg during a trade misstates its cost by the gap, the same blind spot the
Stablecoin quote already accepts for pricing.

The stablecoin gets Lots of its own, and its realised gain is close to zero by
construction. A large realised gain on USDT means the FX rate or the quantity is wrong.
