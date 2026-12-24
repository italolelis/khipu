# 21. A dividend is cash: one signed, tax-netted figure per payer-day

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality fixes on
the Degiro, Trading 212 and ING imports.

## Context

Dividend figures summed the positive rows that looked like dividends. On a real
broker export, four separate things went wrong with that:

- **A restatement read double.** Degiro corrects a payment in bulk by crediting
  it, reversing it, and crediting a lower amount over two days. Counting only
  the credits, a payment of 10 read 20.
- **Withholding tax was lost, or counted as a dividend.** The "Dividend tax
  withheld" line was ignored. When it was later refunded, the refund was
  positive and started with "Dividend", so it counted as a dividend.
- **Currencies were summed at 1:1.** A USD payment was added to a EUR one as if
  they were the same money.
- **A share sale could be income.** A sale of a fund whose name starts with
  "Dividend" matched the same description test.

## Decision

**A dividend is what actually arrived in cash. It is one signed figure per
payer, day and currency, net of the tax withheld on it, and converted at the
payment's own date.**

- A reversal counts against the payment it reverses. A month whose reversals
  exceed its credits keeps its negative sign, and the page says why.
- Withholding tax is netted against the dividend on the same payer-day. It is
  never a dividend of its own.
- Conversion uses the rate on the payment date, never today's rate, as for any
  valuation.
- Rhythm and the forecast read only the days whose net is positive. A reversal
  is not a payment date.
- A row with a share movement is never a dividend and never income.

**One predicate decides what is a dividend**: `DIVIDEND_TYPED`. The description
starts with `dividend`, it is not `dividend tax…` or `dividend reinvest…`, and
`movement is null`. A `.sql` file cannot include another, and the queries are
files so that `sqlc` can read them (ADR-0004). So the predicate is copied into
each query that needs it, and `src/storage/__tests__/dividend-predicate.test.ts`
fails if any copy drifts from the canonical text. A new query that needs it
joins the test's file list. It is never retyped from memory.

Rejected alternatives:

- **Positive rows only.** This is the defect itself: a restatement counts twice
  and a reversal never.
- **Accrual, by ex-date.** No Source gives Khipu an ex-date, so this would be
  an estimate presented as a fact.
- **Floor a negative month at zero**, or hide it. A negative month means a
  restatement landed in it, which is something the reader can check against the
  broker. Flattening it would make the year's total disagree with its months.
- **A predicate in each query, kept in step by hand.** One file loosens its
  `like`, and a dividend becomes income in one figure and an investment in the
  next, with every test green because each query is right about itself.

## Consequences

- A dividend month can be negative. Anything that reads dividend history has
  to accept a signed figure.
- The dividend total is the cash received and can be lower than a broker's
  "gross dividends" figure by the tax withheld. Reconcile against the broker's
  net figure.
- **The description match is the same debt as ADR-0020.** `dividend%` is the
  English wording the adapters write. A broker whose adapter writes `Dividende`
  or `Ausschüttung` drops out of dividends and income, and nothing fails. The
  target is also the same: the adapter declares the row a dividend, and the
  queries read that fact. One follow-up covers both.

## Amendment (#31): a reversal on a later day, and a re-booking after it

Rhythm and the forecast read only the days whose net is positive, so a credit
reversed on a later day still stood as a payment, and its re-booking as a second one.
They now read the payments left after both are applied. The cash totals are unchanged
and keep every row on its own day.

The ledger names neither the payment a reversal reverses nor the reversal a credit
re-books, so both are inferred:

- A reversal comes out of the latest credit of exactly its size in the same currency,
  and failing that out of the latest credits.
- A credit re-books a reversal only when the reversal took back whole payments, the
  credit follows within five days, and it is within half of what was taken back. It
  goes back on the original dates, in proportion and in whole cents. Any other credit is a payment of its
  own, on its own day.
- Several reversals within those days are pooled, unless the credit is exactly the
  size of one of them. The first credit that qualifies closes what it re-books, so a
  re-booking split over two days reads as a smaller re-booking and a payment. Share
  classes of one payer are netted together. Cash totals are unaffected by all three.
- An amount put back is converted at the original payment's rate, so in the reader's
  currency the payments need not add up to the cash total.
