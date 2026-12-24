-- Income per month, per institution, converted. SQLite.
--
-- `./monthly-spend.sql` carries the general argument for the shape — two CTEs,
-- a bound base currency, real column names as grouping keys so no dialect's
-- alias resolution can bite, and why the unconvertible count exists. Four
-- things are specific to income.
--
-- ---------------------------------------------------------------------------
-- ONE, IT READS THE TRANSACTIONS TABLE AND NOT THE ALLOCATIONS VIEW, WHICH IS A
-- MEASURED DECISION AND NOT THE OBVIOUS ONE.
--
-- The spending query reads the view, because a split payment is several
-- categories. Income has no such need — nobody splits a salary across
-- categories — and the first version asked the view anyway, on the principle of
-- one rule in one place. On a copy of a large database (10,000 transactions)
-- that took this query from 2.7 ms to 51.4 ms, and the payer query with it: the
-- view is a compound SELECT, so SQLite refuses to flatten it and builds a
-- co-routine per correlated evaluation. `allocations.ts` says in capitals to
-- re-measure rather than assume; this is that measurement, and against the
-- source table it is free.
--
-- WHAT NAMING ONE TABLE COSTS, STATED RATHER THAN LEFT TO BE DISCOVERED. A
-- property claim on an INFLOW — a loan drawdown, which is borrowed money rather
-- than earnings — still reads as income here. That is a real defect, it predates
-- the move onto the port, and fixing it needs the same treatment and its own
-- measurement rather than a slower query smuggled in beside a payout.
--
-- ---------------------------------------------------------------------------
-- TWO, A CARD CANNOT PAY YOU. Its credits are refunds and settlements, and
-- counting one as income turned a €500 ticket refund into earnings.
--
-- ---------------------------------------------------------------------------
-- THREE, THE FLOOR IS APPLIED AFTER CONVERSION, AND THAT IS WHY IT IS A
-- PARAMETER RATHER THAN A LITERAL.
--
-- It is a guess about whether a credit is earnings or a refund, and a guess has
-- to be about the same SIZE of money everywhere. Against a raw amount it was a
-- different threshold per currency: R$500 is about €85, so four out of five
-- Brazilian refunds cleared a floor meant to catch a salary. So the filter sits
-- in the OUTER query, over the converted figure, rather than in the CTE's WHERE
-- clause over the raw one.
--
-- AND A STATED CATEGORY OUTRANKS IT. An income-bucket category is the reader
-- saying so outright, and a stated answer beats a heuristic — otherwise a €50
-- dividend deliberately filed under "Dividends" is silently dropped from every
-- income figure. Which also means an UNCONVERTIBLE row survives the filter when
-- it carries such a category, and is counted as a hole rather than discarded:
-- `null >= @floor` is null, so only the category branch can keep it.
--
-- ---------------------------------------------------------------------------
-- FOUR, A LIQUIDATED PAYOUT IS NOT INCOME.
--
-- A tender that paid into a bank account IS the bank balance, and counting it
-- here as well made a large deposit read as a month's earnings — the same
-- euro twice, on the month it arrived. The spending query excludes claimed
-- allocations through the view's own claim column; this one cannot, because it
-- does not read the view, so the exclusion is spelled out against `liquidations`
-- directly.
--
-- PER TRANSACTION, WHICH MATCHES WHAT THE VIEW WOULD SAY. A grant's claim is
-- deliberately not split-scoped — a payout arrives as one deposit — so the view
-- marks every allocation of it claimed, and excluding the whole transaction is
-- the same answer more cheaply.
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
   where sp.user_id = @userId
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
    case when (coalesce(a.institution, '') in (select value from json_each(@brokers))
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
           tx.description, tx.counterparty, tx.is_internal, tx.movement, tx.quantity, cast(null as real) as receipt_amount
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
 where t.user_id = @userId
   and t.date <= @through
   and t.is_internal = 0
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
        or (coalesce(a.institution, '') in (select value from json_each(@brokers))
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
    null                  as category_bucket,
    1                                as is_dividend,
    0                                as is_broker_move,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    cast(null as real)                             as receipt_amount,
    null                             as tx_id,
    t.date                           as on_date
  from transactions t
  join accounts a on a.id = t.account_id and a.user_id = t.user_id
 where t.user_id = @userId
   and t.date <= @through
   and t.is_internal = 0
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
    end as base_amount,
    /* THE PARENT OF A PART, converted by the same arithmetic as the row, for the floor alone. */
    case
      when earned.receipt_amount is null then null
      when earned.quote = @base then earned.receipt_amount
      else earned.receipt_amount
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
           then 1 else 0 end)
    as "unconverted",
  /* ONCE PER DEPOSIT: a deposit filed in parts is still one deposit left out. */
  count(distinct case when is_broker_move = 1 then tx_id end) as "brokerDeposits",
  /* A part's amount is its own, so the parts of one deposit add up to it. */
  sum(case when is_broker_move = 1 then base_amount end) as "brokerDepositsAmount"
from converted
-- Both halves are argued above. WHERE rather than HAVING because the question is
-- about a row — is this credit earnings? — and not about a group. An excluded broker
-- deposit is kept only to be counted, and a dividend-day is exempt from the floor by
-- being a dividend.
where is_broker_move = 1
   or coalesce(receipt_base, base_amount) >= @floor
   or category_bucket = 'income'
   or is_dividend = 1
group by month, institution
order by month, institution
