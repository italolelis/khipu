-- Dividend and interest receipts, grouped by day and currency.
--
-- DIVIDENDS ARE SIGNED AND NET OF THEIR WITHHELD TAX; INTEREST STAYS POSITIVE-ONLY.
-- A return counts what actually landed, so a reversed payment and a Degiro
-- "Dividend tax withheld" line (negative, or a positive refund) are summed in —
-- the sum of a day's rows IS the sum of its payer-days' nets, so no per-payer
-- grouping is needed for this reader. `amount > 0` is gone for dividends and kept
-- for interest, which this read still carries because returns include interest
-- (`./dividend-payments.sql` is dividends only, and holds the predicate's argument).
-- SQLite.
--
-- GROUPED BY REAL COLUMNS, NOT ALIASES. `t.date` and `t.currency` are
-- `transactions`' own columns projected under their own names, so neither of
-- AGENTS.md's two recorded `GROUP BY`/`HAVING` traps has an alias to
-- mis-resolve to — there is nothing here for a bare name to bind to but the
-- column it already means. `src/lib/performance.ts` § loadIncome converts each
-- group into the reader's base currency at the group's own date; this read
-- stops at the group.
--
-- BY CURRENCY AS WELL AS BY DATE, so the conversion downstream has something
-- to convert — a single grouping by date alone would sum a dollar receipt and
-- a euro one before either had been converted, the exact 1:1 assumption
-- `src/lib/money/currency.ts` exists to refuse.
--
-- `lower(t.description) like 'dividend%' or … 'interest%'`, AND NOT FOUR
-- PATTERNS IN TWO CASINGS. The query this replaced spelled `'Dividend%'` and
-- `'DIVIDEND%'` as separate branches, which was already defending against
-- SQLite's own case-folding `LIKE` — `./transaction-matches.sql` names the
-- same defence at length: SQLite folds ASCII case in `LIKE` and Postgres does
-- not, so a bare `'Dividend%'` matches "DIVIDEND ADIDAS" here and refuses it
-- there. Folding with `lower()` on both sides makes the two enumerated
-- casings redundant with each other AND brings Postgres up to the same
-- superset SQLite already matched — which is the direction
-- `./transaction-matches.sql` already argues for, and the one khipu-private#147's own
-- acceptance criterion ("dividend figures are identical on both adapters")
-- requires here.
select
  t.date        as "date",
  t.currency    as "currency",
  sum(t.amount) as "amount"
from transactions t
where t.user_id = @userId
  and t.is_internal = 0
  and (
    (
      lower(t.description) like 'dividend%'
      and lower(t.description) not like 'dividend tax%'
      and lower(t.description) not like 'dividend reinvest%'
      and t.movement is null
    )
    or (lower(t.description) like 'dividend tax%' and t.movement is null)
    or (lower(t.description) like 'interest%' and t.amount > 0)
  )
group by t.date, t.currency
order by t.date
