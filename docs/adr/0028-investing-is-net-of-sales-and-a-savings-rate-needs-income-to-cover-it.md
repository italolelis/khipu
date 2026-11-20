# 28. Investing is net of sales within a switch window, and a savings rate needs income that covers it

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality branch.
Records `6dab79d` and `d49ec83`, with two corrections: the carry expires, and a
rate above 100% is withheld. Both are implemented.

## Context

The savings rate is `invest / net income`. It was made partly of things that
are not saving:

- **Reinvestment.** Investing was the gross of a month's buys. A sale was money
  in that no Bucket saw. A month that switched one fund for another therefore
  read as saving the whole purchase price.
- **Dividends counted twice.** A dividend, its withheld tax and its reversals sat
  in the spend Buckets as negative rows and in income as well.
- **A broker's own Deposit and Withdrawal lines** reached income and spending
  when the bank leg on the other side was not held in Khipu.
- **Months with no income** produced a rate of 0, which reads as "saved nothing"
  when the honest answer is "there is no rate".

The fix in `6dab79d` carries a month's net-sale shortfall forward from the first
trade ever, until later buying absorbs it. Grilling found the failure case. With
invented figures: a reader sells €40,000 for a house deposit and the cash leaves
the broker. Their €1,000/month savings plan then reads as €0 invested for forty
months. The carry assumes every sale is reinvested, and nothing checks that.

## Decision

**Investing is a month's buys minus its sells. A sale's proceeds offset buying
only within `SWITCH_WINDOW_DAYS` (31) of the sale, and the rest stops counting.
A savings rate exists only when the month's income is above zero and at least
what was invested. Otherwise it is withheld, with the reason.**

- **Share trades leave every spend Bucket** and return as one line per month,
  "Investments, net of sales". The same predicate is used by monthly, category
  and uncategorised spend, in both dialects.
- **The switch window is anchored to trade dates, not to the page.** A month
  reads the same whichever months a page slices off. A sale whose proceeds are
  not used within 31 days is disinvestment and offsets nothing after that.
- **Net sales are named beside every rate**: Cashflow, the Overview tiles, the
  health score and the API (`net_sales`). They are not income and not saving.
- **Dividends are income on a cash basis, netted per payer per day.** A dividend,
  its withheld tax and a same-day reversal make one figure. A reversal on another
  day lands in its own month, because that is when the cash moved.
- **A broker's own Deposit and Withdrawal lines are neither income nor
  spending.** They move money between the reader's own places.
- **The rate is withheld** with `NO_INCOME_FOR_RATE` when income is zero or less.
  It is withheld with a reason of its own when investing exceeds income: "invested
  more than came in; funded from money already held". Both kinds of month are left
  out of the typical month.

Rejected alternatives:

- **Carry the shortfall for ever** (`6dab79d` as written). A single sale whose
  cash was spent suppresses saving for years.
- **No carry, month by month.** A switch that straddles a month end reads as
  saving the whole purchase.
- **End the carry when cash is withdrawn from the broker.** This is closer to the
  truth for one broker, and wrong for a move between two brokers through the
  reader's bank: the withdrawal ends the carry and the rebuy reads as new saving.
- **Cap the rate at 100%.** That is a made-up number. The rate is undefined there,
  not large.

## Consequences

- The savings rate moves, mostly down, for anyone who traded, received dividends
  or holds a broker whose bank leg Khipu does not see. Months that had a rate
  may now show a dash with a reason.
- **A reader who holds cash for longer than 31 days and then rebuys** has the
  rebuy counted as saving. That overstates it, but the sale sits beside it as net
  sales, so it can be seen.
- The closed form that `6dab79d` uses (a clamped running sum over window
  functions) does not express an expiring carry. The query needs a different
  shape, in both dialects, and `rollup-dialects.test.ts` must pin it.
- The Transactions list stays raw rows, and it says why its buys do not add up to
  Cashflow's investing.
- Release: a PATCH, because these are corrected figures. The API gains `net_sales`
  and a withheld reason. Additive fields would make it MINOR; release the branch
  as one MINOR (ADR-0027). The notes lead with the savings rate and the house
  deposit case above.
- **Implemented:** `SWITCH_WINDOW_DAYS` and the expiring offset
  (`netTradesByMonth` in `lib/net-sales.ts`, over per-day trade rows from
  `monthly-spend.sql`), and the over-100% withheld reason
  (`INVESTED_MORE_THAN_INCOME`, for a month, the typical month, the score's year
  and the Overview's money flow). A month's own buys and sells net first, whichever
  came first; what it sold beyond that offsets LATER buys, oldest sale first,
  dated by the month's last sale.
