-- Every dividend, one row per payer-day-currency-instrument, NET OF THE TAX WITHHELD ON IT,
-- oldest first. Postgres.
--
-- The SQLite copy carries the argument: the dividend-typed predicate and why it is
-- a prefix, why the rows are netted signed per payer-day, why the tax netting is
-- Degiro-only in practice, and why interest is no longer here. The predicate text
-- is held identical across files by `src/storage/__tests__/dividend-predicate.test.ts`.
--
-- TWO THINGS DIFFER. `$1` for `@userId`. And `t.is_internal = false` rather than
-- `= 0` — `integer` on SQLite, a real `boolean` here, and `= 0` is `operator does
-- not exist: boolean = integer`.
--
-- NO CAST: `sum` over `double precision` is `double precision`, and nothing here is
-- an integer count, so none of the `bigint`-as-a-string traps apply.
with family as (
  select
    t.date                                     as on_date,
    t.currency                                 as currency,
    coalesce(t.counterparty, t.description)    as payer,
    t.description                              as description,
    t.security_id                              as security_id,
    t.amount                                   as raw_amount,
    case when lower(t.description) like 'dividend tax%' then 1 else 0 end as is_tax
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
    )
),
-- TWO INSTRUMENTS UNDER ONE NAME PAYING ON ONE DAY ARE TWO ROWS. Grouping them by the
-- name alone merged them onto the lower id (`min`), and a sold position's id then took
-- the held one's payment and its forecast. So an identified row is grouped by its
-- instrument, and `named` counts the instruments a payer-day names.
named as (
  select on_date, currency, payer,
         min(security_id)                as only_id,
         count(distinct security_id)     as ids
  from family
  where security_id is not null
  group by on_date, currency, payer
),
-- AN UNIDENTIFIED ROW STILL NETS AGAINST ITS DIVIDEND. A withholding-tax line the
-- broker did not tie to an instrument takes the one instrument its payer-day names,
-- so it lands on that dividend. When two instruments share the name that day it is
-- not guessed onto either: it keeps no instrument and stays under the name.
filed as (
  select
    f.on_date, f.currency, f.payer, f.description, f.raw_amount, f.is_tax,
    case
      when f.security_id is not null then f.security_id
      when n.ids = 1 then n.only_id
    end                                       as instrument
  from family f
  left join named n
    on n.on_date = f.on_date and n.currency = f.currency and n.payer = f.payer
)
select
  on_date                       as "date",
  sum(raw_amount)               as "amount",
  payer                         as "payer",
  coalesce(min(case when is_tax = 0 then description end), min(description))
                                as "description",
  currency                      as "currency",
  /* THE INSTRUMENT the row is filed under (see `filed`), so a payer can be matched to
     a holding by what it IS and not by what it is called. Null when the row names no
     instrument and its payer-day names two. */
  instrument                    as "securityId"
from filed
group by on_date, currency, payer, instrument
order by on_date, payer, currency, coalesce(instrument, '')
