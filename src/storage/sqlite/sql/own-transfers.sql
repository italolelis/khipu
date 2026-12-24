-- Money that moved to or from an account Khipu does not hold, per month, per
-- institution, converted. SQLite.
--
-- WHAT IT READS: the legs netting flagged `internal_reason = 'own_name'` — a
-- counterparty that is the owner's own name, with no partner account imported
-- (`src/lib/transfers.ts` § the own-name pass). Being internal, they are in
-- neither the income nor the spending reads; this is where they are NAMED, so the
-- screens that print a savings rate can say how much money the rate is blind to.
--
-- GROSS, NOT NET, ON PURPOSE. An inflow and an outflow of the same size are a round
-- trip, and netting them would report a gap of nothing for a month in which half
-- the income went elsewhere and the other half came back. The caller compares
-- inflow + outflow with the month's remaining income and says so.
--
-- A CREDIT CARD'S INFLOW IS LEFT OUT: income never counted a credit there
-- (`./monthly-income.sql`), so a payment into the card is not income this gap
-- could have hidden. Its outflows stay.
--
-- CONVERTED ROW BY ROW at the rate on the day, the way `./monthly-income.sql` does;
-- a row with no rate is counted (`unconverted`) rather than added unconverted or
-- dropped without a word. Real column names as the grouping keys, for the reason
-- `./monthly-spend.sql` gives.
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
 where t.user_id = @userId
   and t.date <= @through
   and t.is_internal = 1
   and t.internal_reason = 'own_name'
   and not (a.kind = 'credit' and t.amount > 0)
),
converted as (
  select
    legs.*,
    case
      when legs.quote = @base then legs.raw_amount
      else legs.raw_amount
           / (case when legs.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = legs.quote
                   and fx.date <= legs.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when @base = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = @base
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
  sum(case when base_amount is null then 1 else 0 end)              as "unconverted"
from converted
group by month, institution
order by month, institution
