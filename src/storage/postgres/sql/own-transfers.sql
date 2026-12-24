-- Money that moved to or from an account Khipu does not hold, per month, per
-- institution, converted. Postgres.
--
-- The argument is in `../../sqlite/sql/own-transfers.sql`; this is the same query in
-- this dialect. `is_internal` is a real boolean here, `unconverted` is cast to int
-- because `sum` over an integer is a bigint and `pg` returns a bigint as a string.
with legs as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    t.amount                         as raw_amount,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.date                           as on_date
  from transactions t
  join accounts a on a.id = t.account_id and a.user_id = t.user_id
 where t.user_id = $1
   and t.date <= $3
   and t.is_internal = true
   and t.internal_reason = 'own_name'
   and not (a.kind = 'credit' and t.amount > 0)
),
converted as (
  select
    legs.*,
    case
      when legs.quote = $2 then legs.raw_amount
      else legs.raw_amount
           / (case when legs.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = legs.quote
                   and fx.date <= legs.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when $2 = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = $2
                   and fx.date <= legs.on_date
                 order by fx.date desc
                 limit 1
             ) end)
    end as base_amount
  from legs
)
select
  month,
  institution,
  coalesce(sum(case when base_amount > 0 then base_amount end), 0)  as "inflow",
  coalesce(sum(case when base_amount < 0 then -base_amount end), 0) as "outflow",
  sum(case when base_amount is null then 1 else 0 end)::int         as "unconverted"
from converted
group by month, institution
order by month, institution
