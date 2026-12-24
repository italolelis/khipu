-- Income per month, per institution, converted. Postgres.
--
-- The SQLite copy carries everything specific to income: why it reads the
-- transactions table rather than the allocations view and what that costs, why a
-- credit card cannot pay you, why the floor is applied after conversion and how
-- a stated income category outranks it, and why a liquidated payout is excluded
-- against `liquidations` directly. None of it is restated.
--
-- `./monthly-spend.sql` in this directory carries the dialect differences, and
-- they are the same three here: `$1`/`$2` for the named parameters (with `$3`
-- for the floor), `t.is_internal = false` because the column is a real
-- `boolean`, and `::int` on the unconvertible count because `sum` over an
-- integer is `bigint` and `pg` returns a `bigint` as a string.
--
-- ONE DIFFERENCE IS THIS FILE'S OWN, AND IT IS THE ONE WORTH CHECKING RATHER
-- THAN ASSUMING. `where base_amount >= $3 or category_bucket = 'income'`
-- references CTE columns in a WHERE clause that runs before the grouping, which
-- both dialects allow — but the three-valued logic has to match too, because
-- `base_amount` is NULL for a row in a currency with no published rate. `null >=
-- $3` is null and therefore not true in both, so such a row survives only
-- through the category branch. That is the intended behaviour and it was
-- confirmed on this server: an unconvertible credit with an income category is
-- kept and counted as a hole, and one without is dropped entirely. Had Postgres
-- differed, the month's income would have been short by a payment on one adapter
-- and complete on the other, with nothing on screen saying which.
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
-- THE EXCLUDED DEPOSITS ARE COUNTED (`brokerDeposits`), so the month can say how many
-- were left out rather than quietly be short by them.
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
    t.amount                         as raw_amount,
    /* THE CATEGORY'S BUCKET, CARRIED RATHER THAN COMPARED HERE, because the
       comparison belongs beside the floor it overrides and both have to happen
       after conversion. */
    c.bucket                         as category_bucket,
    0                                as is_dividend,
    case when (coalesce(a.institution, '') = any($4)
          and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%'))
         then 1 else 0 end           as is_broker_move,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.receipt_amount                 as receipt_amount,
    t.id                             as tx_id,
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
   /* A BROKER'S OWN DEPOSIT IS COUNTED AS LEFT OUT WHATEVER IT IS FILED UNDER, in parts or whole: it is in
      neither the total (below) nor spending (`./monthly-spend.sql`), so a Category must not hide it. */
   and (coalesce(c.bucket, 'income') = 'income'
        or (coalesce(a.institution, '') = any($4)
            and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')))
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
),
dividend_days as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    sum(t.amount)                    as raw_amount,
    null::text                  as category_bucket,
    1                                as is_dividend,
    0                                as is_broker_move,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    null::double precision                             as receipt_amount,
    null::integer                             as tx_id,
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
  /* NULL WHEN NOTHING IN THE GROUP COUNTED: every row unconvertible, or a group made
     only of excluded broker deposits. The caller skips a null total. */
  sum(case when is_broker_move = 0 then base_amount end) as "total",
  sum(case when is_broker_move = 0 and raw_amount is not null and base_amount is null
           then 1 else 0 end)::int
    as "unconverted",
  /* ONCE PER DEPOSIT: a deposit filed in parts is still one deposit left out. */
  count(distinct case when is_broker_move = 1 then tx_id end)::int as "brokerDeposits",
  /* A part's amount is its own, so the parts of one deposit add up to it. */
  sum(case when is_broker_move = 1 then base_amount end) as "brokerDepositsAmount"
from converted
-- Both halves are argued above. WHERE rather than HAVING because the question is
-- about a row — is this credit earnings? — and not about a group. An excluded broker
-- deposit is kept only to be counted, and a dividend-day is exempt from the floor by
-- being a dividend.
where is_broker_move = 1
   or coalesce(receipt_base, base_amount) >= $3
   or category_bucket = 'income'
   or is_dividend = 1
group by month, institution
order by month, institution
