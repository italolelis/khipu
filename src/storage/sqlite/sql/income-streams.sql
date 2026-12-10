-- Income per month, per institution, per Category. SQLite. (khipu-private#420)
--
-- `./monthly-income.sql` WITH THREE MORE KEYS. Every predicate, the floor, the
-- conversion and the reasons for them are argued there and are copied here
-- verbatim ON PURPOSE: the rows of one month must sum to that read's total, and
-- the way to keep two files saying the same thing is a test that adds them up
-- (`src/db/__tests__/income-streams.test.ts`).
--
-- GROUPED ON `stream_id` / `stream_name` / `category_bucket`, WHICH ARE CTE
-- COLUMNS NAMED DIFFERENTLY FROM THE TABLES'. A `GROUP BY` over an output alias
-- that shares a table column's name binds the table column in both dialects
-- (AGENTS.md § Persistence), and Postgres then refuses what else the select reads.
--
-- A NULL CATEGORY IS ITS OWN GROUP, the unsorted income. The `order by` is only
-- for stable output: NULLs sort first on SQLite and last on Postgres, and the
-- caller keys on the id and sorts by amount.
with ordinary as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    t.amount                         as raw_amount,
    /* THE CATEGORY'S BUCKET, CARRIED RATHER THAN COMPARED HERE, because the
       comparison belongs beside the floor it overrides and both have to happen
       after conversion. */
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
  -- User-scoped on the joins as well as the WHERE clause; see the spend query.
  join accounts a        on a.id = t.account_id  and a.user_id = t.user_id
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
 where t.user_id = @userId
   and t.is_internal = 0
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
   and not (coalesce(a.institution, '') in (select value from json_each(@brokers))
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
 where t.user_id = @userId
   and t.is_internal = 0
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
  left join categories c on c.id = dd.div_category and c.user_id = @userId
),
converted as (
  select
    earned.*,
    case
      when earned.quote = @base then earned.raw_amount
      else earned.raw_amount
           / (case when earned.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = earned.quote
                   and fx.date <= earned.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when @base = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = @base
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
  sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)
    as "unconverted"
from converted
-- Both halves are argued above. WHERE rather than HAVING because the question is
-- about a row — is this credit earnings? — and not about a group.
where base_amount >= @floor
   or category_bucket = 'income'
   or is_dividend = 1
group by month, institution, stream_id, stream_name, category_bucket
order by month, institution, stream_name
