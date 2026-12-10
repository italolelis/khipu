-- Income per month, per institution, per Category. Postgres. (khipu-private#420)
--
-- The SQLite copy argues everything. The dialect differences are those of
-- `./monthly-income.sql`: `$1`/`$2`/`$3` for user, base and floor,
-- `t.is_internal = false`, and `::int` on the unconverted count.
--
-- `category_bucket`, `stream_id` and `stream_name` are CTE columns, so the
-- grouping never binds a table column by accident (AGENTS.md § Persistence).
with ordinary as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    t.amount                         as raw_amount,
    c.bucket                         as category_bucket,
    c.id                             as stream_id,
    c.name                           as stream_name,
    0                                as is_dividend,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.date                           as on_date
  from transactions t
  join accounts a        on a.id = t.account_id  and a.user_id = t.user_id
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
 where t.user_id = $1
   and t.is_internal = false
   and a.kind <> 'credit'
   and t.amount > 0
   and t.movement is null  -- a share SELL's proceeds are the depot changing shape, never income (ADR-0021)
   /* A ROW THAT MOVED SHARES IS NEVER EARNINGS, WHATEVER ITS `movement` SAYS. A
      fill an adapter did not mark `trade` (a coin sold on an exchange) is the
      depot changing shape, and filing it under an income Category — the only kind
      the review queue used to offer a credit — must not turn it into a salary.
      THE SIGNAL IS THE QUANTITY, NOT THE SECURITY: every adapter that writes a fill
      writes a quantity, while a cash coupon or an interest distribution names the ISIN
      it came from and moves no shares, and keying on `security_id` dropped them.
      The same guard is in the other three income reads. */
   and t.quantity is null
   /* A CREDIT UNDER A SPENDING CATEGORY IS A REFUND, NOT EARNINGS, however large.
      The floor is a guess for a credit nobody filed; a Category the reader chose
      outranks it in both directions. The refund is netted against that Category
      in `./monthly-spend.sql`, so the euro is counted once, on the spending side.
      An uncategorised credit has no bucket and is still judged by the floor. */
   and coalesce(c.bucket, 'income') = 'income'
   -- `./monthly-income.sql` leaves these three out of the ordinary path, so this does
   -- too: a broker deposit or withdrawal is own money moving, and dividends and their
   -- tax lines enter below, netted per payer-day.
   and not (coalesce(a.institution, '') = any($4)
            and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%'))
   and not (
     lower(t.description) like 'dividend%'
        and lower(t.description) not like 'dividend tax%'
        and lower(t.description) not like 'dividend reinvest%'
   )
   and not (lower(t.description) like 'dividend tax%')
   and not exists (
     select 1 from liquidations lq
      where lq.user_id = t.user_id
        and lq.transaction_id = t.id
   )
),
/* DIVIDENDS, ONE SIGNED FIGURE PER PAYER-DAY, exactly as `./monthly-income.sql`
   counts them and exempt from the floor the same way. The stream is the Category of
   the payer-day's dividend row, not its tax line's: the tax is part of the payment. */
dividend_days as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    sum(t.amount)                    as raw_amount,
    max(case when lower(t.description) not like 'dividend tax%' then t.category_id end) as div_category,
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
   and t.is_internal = false
   and a.kind <> 'credit'
   and t.movement is null
   and (
     (
       lower(t.description) like 'dividend%'
        and lower(t.description) not like 'dividend tax%'
        and lower(t.description) not like 'dividend reinvest%'
     )
     or lower(t.description) like 'dividend tax%'
   )
 group by t.date, t.currency, a.institution, coalesce(t.counterparty, t.description)
),
earned as (
  select * from ordinary
  union all
  select
    dd.month, dd.institution, dd.raw_amount,
    c.bucket as category_bucket, c.id as stream_id, c.name as stream_name,
    1 as is_dividend, dd.quote, dd.on_date
  from dividend_days dd
  left join categories c on c.id = dd.div_category and c.user_id = $1
),
converted as (
  select
    earned.*,
    case
      when earned.quote = $2 then earned.raw_amount
      else earned.raw_amount
           / (case when earned.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = earned.quote
                   and fx.date <= earned.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when $2 = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = $2
                   and fx.date <= earned.on_date
                 order by fx.date desc
                 limit 1
             ) end)
    end as base_amount
  from earned
)
select
  month,
  institution,
  stream_id        as "categoryId",
  stream_name      as "category",
  category_bucket  as "bucket",
  sum(base_amount) as "total",
  sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)::int
    as "unconverted"
from converted
where base_amount >= $3
   or category_bucket = 'income'
   or is_dividend = 1
group by month, institution, stream_id, stream_name, category_bucket
order by month, institution, stream_name
