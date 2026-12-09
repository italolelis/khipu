-- Capital income and the Tax at source taken from it, row by row. SQLite. #47.
--
-- WHAT A TAX PACK SUMS, AND NOT A SUM. One row per payment and per tax row, so
-- the pack can pair each tax with the payment it names (`tax_of`, the payment's
-- external id in the same account) and say which payment a figure came from.
-- Every amount is in its own currency; the caller converts at the row's date.
--
-- THE DIVIDEND IS THE CANONICAL PREDICATE, copied and held identical by
-- `src/storage/__tests__/dividend-predicate.test.ts`: a dividend here is the same
-- row it is on the Dividends page. Its tax lines are the dividend-tax predicate,
-- or any row an adapter linked as Tax at source. Interest is the reading
-- `./performance-income.sql` uses.
--
-- `paid_on` FALLS BACK TO `security_id` ON A ROW THAT MOVES NO SHARES, which is
-- how the Degiro adapter recorded the Security on a cash line before `paid_on`
-- existed; a row with a quantity is a trade, never a payment's Security.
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
    or t.tax_of is not null
  )
order by t.date, t.id
