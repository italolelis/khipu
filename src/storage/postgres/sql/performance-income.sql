-- Dividend and interest receipts, grouped by day and currency.
--
-- DIVIDENDS ARE SIGNED AND NET OF THEIR WITHHELD TAX; INTEREST STAYS POSITIVE-ONLY.
-- A return counts what actually landed, so a reversed payment and a Degiro
-- "Dividend tax withheld" line (negative, or a positive refund) are summed in —
-- the sum of a day's rows IS the sum of its payer-days' nets, so no per-payer
-- grouping is needed for this reader. `amount > 0` is gone for dividends and kept
-- for interest, which this read still carries because returns include interest
-- (`./dividend-payments.sql` is dividends only, and holds the predicate's argument).
-- Postgres.
--
-- The SQLite copy carries the argument: why the grouping keys are real columns
-- rather than aliases, why the group is by currency as well as by date, and
-- why the text match is `lower(...) like 'dividend%'` rather than the four
-- explicitly-cased patterns the query this replaced used.
--
-- TWO THINGS DIFFER. `$1` for `@userId`, repeated where SQLite binds a name
-- once. And `t.is_internal = false` rather than `= 0` — `integer` on SQLite, a
-- real `boolean` here, and `= 0` is `operator does not exist: boolean =
-- integer` rather than a slightly wrong answer.
--
-- `sum(t.amount)` NEEDS NO CAST: `sum` over `double precision` is `double
-- precision`, which is what ADR-0004's refusal to make money `numeric` buys.
-- The `::int` every count in this directory needs is about `bigint`, and
-- nothing summed here is an integer.
select
  t.date        as "date",
  t.currency    as "currency",
  sum(t.amount) as "amount"
from transactions t
where t.user_id = $1
  and t.is_internal = false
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
