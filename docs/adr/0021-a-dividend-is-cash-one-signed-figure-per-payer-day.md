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

## Amendment (#31): a reversal on a later day

Rhythm and the forecast read only the days whose net is positive, so a credit
reversed on a later day still stood as a payment. They now read what is left of the
credits once reversals come off. Cash is unchanged: every total, month and list keeps
each booking on its own day. This replaces the fourth bullet of the Decision.

- A reversal comes off the latest credit of exactly its size booked on or before its
  day, otherwise off the latest credits in turn. A credit reduced to nothing is gone.
  A partly reduced one keeps its date and rate. What exceeds the known credits is
  left to cash.
- A credit booked after a reversal is simply a payment, on its own day and at that
  day's rate. Khipu does not guess that it books the reversed one again.
- Matching uses the booked currency and the broker's own payer label, and never pairs
  two different Securities (`paid_on`).
- When no credit has the reversal's size and an earlier day's credit is reduced, the
  payer's confidence is low.

Two limits:

- A year reversed and booked again in one lump becomes one payment.
- With no `paid_on`, two Securities given the same label cannot be told apart.
