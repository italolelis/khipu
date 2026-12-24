-- Income per month, broken down by who paid. Postgres.
--
-- The SQLite copy carries the argument: this is the same money as
-- `./monthly-income.sql` on a different axis, every filter must stay identical
-- to that query's, and the label is an income-bucket category where one is set
-- and the counterparty otherwise.
--
-- `./monthly-spend.sql` carries the dialect differences, and they are the same
-- three: numbered placeholders, `t.is_internal = false` because the column is a
-- real `boolean`, and `::int` on the unconvertible count.
--
-- ONE THING IS THIS FILE'S OWN AND IT IS A GROUPING QUESTION RATHER THAN A
-- SYNTAX ONE. Three of the five grouping keys are nullable — `payer`,
-- `category`, and `institution` through its `coalesce` — and a NULL group key
-- behaves the same way in both dialects: `group by` treats all NULLs as one
-- group, unlike a unique index. That was worth confirming rather than assuming,
-- because if Postgres had split them the payer breakdown would have one line per
-- unnamed payer here and one line for all of them on SQLite, and both would look
-- like plausible screens.
--
-- `nullif(trim(coalesce(…)))` IS IDENTICAL IN BOTH, and `trim` with no
-- arguments strips spaces on both. It is not decoration: a statement carrying a
-- blank counterparty column would otherwise produce a payer line labelled with
-- nothing.
-- ---------------------------------------------------------------------------
-- DIVIDENDS ARE NETTED PER PAYER-DAY AND ENTER SIGNED, INDEPENDENT OF THE FLOOR.
--
-- A dividend-typed row (`./dividend-payments.sql` holds the predicate and the
-- argument; `src/storage/__tests__/dividend-predicate.test.ts` holds the copies
-- identical) is not a credit that might be a refund — it is income by its own
-- description, and counting it row by row got three things wrong. A reversal was
-- ignored because `amount > 0` dropped it while the credit it reversed stayed, so
-- twenty read on ten. The "Dividend tax withheld" line was ignored or, when it was
-- a positive refund, counted as earnings. And a €30 dividend fell under a floor
-- meant to catch a salary. So the `dividend_days` CTE sums the dividend rows and
-- their tax rows per (day, institution, currency, payer) — SIGNED, so a negative
-- day (reversals exceeded payments) is a negative contribution rather than a
-- missing one — and the outer filter exempts them from the floor, the way a stated
-- income category is. Reversals and withheld tax are therefore counted exactly
-- once, here: the spend queries leave the same rows out of every bucket.
--
-- A SHARE SALE IS NOT INCOME. `t.movement is null` keeps every row that moved
-- shares (a SELL's proceeds are the depot changing shape, not earnings) out of
-- the ordinary path. Nothing seeds a rule that did this for Trading 212; the
-- comment in `trading212.ts` that said so was false.
--
-- A BROKER DEPOSIT OR WITHDRAWAL IS THE OWNER MOVING OWN MONEY, NOT EARNING IT. A
-- row described as a Deposit or Withdrawal on an account of an investment
-- institution (the adapters registered as a broker or pension, bound as an array
-- the way `./security-moves.sql` binds its accounts) is left out. Where the bank's
-- other leg was imported the transfer matcher already marked both internal; this is
-- the leg with no partner, which would otherwise read as a salary the day it
-- cleared the floor. Performance contributions are unaffected: they come from trades.
--
with /* THE SPLITS THAT STILL ADD UP TO THEIR PARENT, AND ONLY THOSE ARE READ BY THEIR PARTS. A split is checked when it
   is saved, but the importer can change the parent afterwards (a corrected amount, or a credit that turns out to be
   a debit) and leave the parts as they were. Parts that no longer add up to the parent as it is now are stale: the
   row is then read as the parent, as an unsplit one is, by the income reads and by the spend reads alike, so one
   euro is never earnings on one side and a refund on the other (the spend reads make one exception, for a payment,
   which no income read takes: `./monthly-spend.sql`). The sum implies the sign: a part has the parent's
   direction when it was saved, and nothing else adds up to a parent of the other sign. ADDING UP IS THE WRITER'S
   TEST (`src/db/allocations.ts`), DIGIT FOR DIGIT: `Math.round(amount * 100)` on each part, which is
   `floor(x * 100 + 0.5)`. SQL `round` is not: it takes a negative tie away from zero, and Postgres takes a double's
   tie to even, so a split the writer accepted read as stale. */
agreeing_splits as (
  select sp.transaction_id
    from transaction_splits sp
    join transactions tx on tx.id = sp.transaction_id and tx.user_id = sp.user_id
   where sp.user_id = $1
   group by sp.transaction_id, tx.amount
  having sum(floor(sp.amount * 100 + 0.5)) = floor(tx.amount * 100 + 0.5)
),
ordinary as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    /* EMPTY IS NOT A PAYER. A statement that carries a blank counterparty
       column would otherwise produce a payer line labelled with nothing, which
       reads as a payment from somebody the app declined to name. */
    nullif(trim(coalesce(t.counterparty, '')), '') as payer,
    t.description                    as description,
    -- Only an INCOME-bucket category is a label. Any other category on a credit
    -- is a filing decision about a refund and says nothing about who paid.
    case when c.bucket = 'income' then c.name end  as category,
    t.amount                         as raw_amount,
    c.bucket                         as category_bucket,
    0                                as is_dividend,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.receipt_amount                 as receipt_amount,
    t.date                           as on_date
  /* A CREDIT FILED IN PARTS IS READ BY ITS PARTS, as `./monthly-spend.sql` reads it through the allocations view.
     Splitting clears the parent's own Category, so the parent alone looks like an unfiled credit over the
     floor while its parts are netted as refunds on the spending side: the same money as earnings AND as a
     smaller spend, and as earnings it retired a hand-reconstructed month. A part is judged as a whole credit is
     (its Category's bucket), so a receipt split between earnings and a refund keeps the earnings. THE FLOOR IS
     THE RECEIPT'S, NOT THE PART'S: `receipt_amount` is the parent's amount on a part (null on a whole credit), and
     the floor test below reads it converted, so a receipt at or above the floor filed in small income parts keeps
     all of them. Parts that no longer add up to their parent are not read (`agreeing_splits`): the parent is.
     The table and its index, not the view: see the first note above. */
  from (
    select tx.id, tx.user_id, tx.account_id, tx.date, tx.currency, tx.amount, tx.category_id,
           tx.description, tx.counterparty, tx.is_internal, tx.movement, tx.quantity, null::double precision as receipt_amount
      from transactions tx
     where tx.id not in (select transaction_id from agreeing_splits)
    union all
    select tx.id, tx.user_id, tx.account_id, tx.date, tx.currency, sp.amount, sp.category_id,
           tx.description, tx.counterparty, tx.is_internal, tx.movement, tx.quantity, tx.amount
      from transaction_splits sp
      join transactions tx on tx.id = sp.transaction_id and tx.user_id = sp.user_id
     where sp.transaction_id in (select transaction_id from agreeing_splits)
  ) t
  join accounts a        on a.id = t.account_id  and a.user_id = t.user_id
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
 where t.user_id = $1
   and t.date <= $5
   and t.is_internal = false
   and a.kind <> 'credit'
   and t.amount > 0
   and t.movement is null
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
   and not (
     lower(t.description) like 'dividend%'
        and lower(t.description) not like 'dividend tax%'
        and lower(t.description) not like 'dividend reinvest%'
        and t.movement is null
   )
   and not (lower(t.description) like 'dividend tax%' and t.movement is null)
   and not exists (
     select 1 from liquidations lq
      where lq.user_id = t.user_id
        and lq.transaction_id = t.id
   )
   and not (coalesce(a.institution, '') = any($4)
          and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%'))
),
dividend_days as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    min(nullif(trim(coalesce(t.counterparty, '')), '')) as payer,
    /* THE DIVIDEND'S OWN WORDING where there is one, so a payer-day is not labelled by
       its tax line; the tax line's only when it stands alone (a refund). */
    coalesce(min(case when lower(t.description) like 'dividend tax%' then null else t.description end),
             min(t.description)) as description,
    null::text                  as category,
    sum(t.amount)                    as raw_amount,
    null::text                  as category_bucket,
    1                                as is_dividend,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    null::double precision                             as receipt_amount,
    t.date                           as on_date
  from transactions t
  join accounts a on a.id = t.account_id and a.user_id = t.user_id
 where t.user_id = $1
   and t.date <= $5
   and t.is_internal = false
   and a.kind <> 'credit'
   and (
     (
       lower(t.description) like 'dividend%'
        and lower(t.description) not like 'dividend tax%'
        and lower(t.description) not like 'dividend reinvest%'
        and t.movement is null
     )
     or (lower(t.description) like 'dividend tax%' and t.movement is null)
   )
 group by t.date, t.currency, a.institution, coalesce(t.counterparty, t.description)
),
earned as (
  select * from ordinary
  union all
  select * from dividend_days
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
    end as base_amount,
    /* THE PARENT OF A PART, converted by the same arithmetic as the row, for the floor alone. */
    case
      when earned.receipt_amount is null then null
      when earned.quote = $2 then earned.receipt_amount
      else earned.receipt_amount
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
    end as receipt_base
  from earned
)
select
  month,
  institution,
  payer,
  description,
  category,
  /* NULLABLE, AND THE OLD DECLARATION DENIED IT. Every row in a group can be in
     a currency with no rate. Added in, it makes this payer NaN — which the
     filter downstream drops, quietly — and takes the "payer not recorded"
     remainder for the whole month with it. No error, one line missing, nothing
     to trace it to. */
  sum(base_amount) as "total",
  sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)::int
    as "unconverted"
from converted
where coalesce(receipt_base, base_amount) >= $3
   or category_bucket = 'income'
   or is_dividend = 1
group by month, institution, payer, description, category
/* `coalesce` ON EVERY NULLABLE KEY, so the two adapters agree on the sequence:
   NULLs sort first here and last on Postgres, and three of these five keys are
   nullable. See `./monthly-spend.sql` for why the ordering exists at all. */
order by month, institution, coalesce(payer, ''), description, coalesce(category, '')
