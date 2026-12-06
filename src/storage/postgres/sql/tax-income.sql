-- Capital income and the Tax at source taken from it, row by row. Postgres. #47.
--
-- The SQLite twin carries the argument. `is_internal` is a real boolean here.
select
  t.id            as "id",
  t.account_id    as "accountId",
  t.external_id   as "externalId",
  t.date          as "date",
  t.amount        as "amount",
  t.currency      as "currency",
  t.description   as "description",
  coalesce(t.paid_on, case when t.quantity is null then t.security_id end) as "paidOn",
  t.tax_of        as "taxOf",
  t.tax_country   as "taxCountry",
  case
    when t.tax_of is not null then 'tax'
    when lower(t.description) like 'dividend tax%' and t.movement is null then 'tax'
    when lower(t.description) like 'interest%' then 'interest'
    else 'dividend'
  end             as "kind"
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
    or t.tax_of is not null
  )
order by t.date, t.id
