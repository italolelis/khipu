-- Every dividend, one row per payer-day-currency, Security and leg, NET OF THE TAX
-- WITHHELD ON IT, oldest first. Postgres.
--
-- The SQLite copy carries the argument: the dividend-typed predicate and why it is
-- a prefix, why the rows are signed and split by leg and `paid_on`, why the tax netting is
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
    t.amount                                   as raw_amount,
    t.paid_on                                  as paid_on,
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
legs as (
  select
    on_date, currency, payer, description, raw_amount, is_tax,
    coalesce(paid_on, case when is_tax = 1 then
      max(case when is_tax = 0 then paid_on end) over (partition by on_date, currency, payer)
    end)                                       as security,
    case when (raw_amount > 0) = (is_tax = 0) then 1 else -1 end as leg
  from family
)
select
  on_date                       as "date",
  sum(raw_amount)               as "amount",
  payer                         as "payer",
  coalesce(min(case when is_tax = 0 then description end), min(description))
                                as "description",
  currency                      as "currency",
  security                      as "paidOn"
from legs
group by on_date, currency, payer, security, leg
order by on_date, payer, currency, coalesce(security, ''), leg
