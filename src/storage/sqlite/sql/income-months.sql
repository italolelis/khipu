-- Months of earnings, converted, newest first. SQLite.
--
-- `./monthly-income.sql` FOR ONE READER RATHER THAN FOR THE ROLLUP, and the
-- shared argument is there: why the conversion is per row at each row's own
-- date, why the base is bound rather than inlined, what the `1.0` in each rate
-- expression buys. Three things are specific to this file.
--
-- ONE, THE FLOOR IS COMPARED AFTER CONVERSION AND PER ROW, WHICH IS THE WHOLE
-- POINT OF IT BEING A PARAMETER. Against a raw amount it was a different
-- threshold in every currency: 600 units at six to the euro is €100, which is
-- not a salary, and it cleared a floor meant to catch one. And it is per ROW and
-- not per month total — the question is whether a single credit is large enough
-- to look like earnings, so twenty €30 refunds must not add up to a salary.
--
-- TWO, IT READS `transactions` AND NOT THE ALLOCATIONS VIEW. Income is not split
-- — a salary arrives as one credit — and `src/db/rollup.ts` records the
-- measurement that settles it: the view is a compound SELECT, so SQLite refuses
-- to flatten it and the same query costs 2.7 ms against the table and 51.4 ms
-- against the view. The rollup's income read made the same call for the same
-- reason.
--
-- THREE, A CREDIT-CARD ACCOUNT IS EXCLUDED OUTRIGHT. A positive on a card is a
-- refund, never earnings, and this is the one read in the app where that
-- distinction sets a TARGET rather than a chart: `budgetSummary` divides by this
-- figure to produce a savings rate, so a year of large refunds would raise the
-- expectation the plan is measured against.
--
-- THE WINDOW IS NOT HERE, AND THAT IS DELIBERATE. `budgetSummary` keeps twelve
-- complete months and never the current one — a month in progress is always
-- short — and it drops the current one by comparing against today's `YYYY-MM`.
-- A `.sql` file has no business knowing what day it is: a query that computed
-- "this month" would be a query whose answer changed at midnight in whatever
-- timezone the server happened to be in, and the caller already has the clock.
--
-- A GROUP WHOSE EVERY CREDIT WAS UNCONVERTIBLE IS ABSENT RATHER THAN SHORT,
-- exactly as in `./category-spend.sql` and for the same reason: the caller has
-- nowhere to print a count of what it lost. Recorded as a limitation, and the
-- adapters are absent in the same way.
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
   where sp.user_id = @userId
   group by sp.transaction_id, tx.amount
  having sum(floor(sp.amount * 100 + 0.5)) = floor(tx.amount * 100 + 0.5)
),
ordinary as (
  select
    substr(t.date, 1, 7)             as month,
    t.amount                         as raw_amount,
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
  join accounts a on a.id = t.account_id and a.user_id = t.user_id
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
 where t.user_id = @userId
   and t.is_internal = 0
   and a.kind <> 'credit'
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
   and not (coalesce(a.institution, '') in (select value from json_each(@brokers))
          and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%'))
),
dividend_days as (
  select
    substr(t.date, 1, 7)             as month,
    sum(t.amount)                    as raw_amount,
    1                                as is_dividend,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    cast(null as real)                             as receipt_amount,
    t.date                           as on_date
  from transactions t
  join accounts a on a.id = t.account_id and a.user_id = t.user_id
 where t.user_id = @userId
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
  month            as "month",
  sum(base_amount) as "total"
from converted
/* THE FLOOR IS A PREDICATE ON THE CONVERTED CTE COLUMN, which is what lets it
   be written once. The statement this replaced interpolated the whole
   conversion expression THREE TIMES — into the SELECT, into the WHERE and into
   the HAVING — because SQLite resolves a bare column in HAVING to the source
   column rather than the SELECT alias, so there was no name to refer to. A
   column of a CTE is a real column, so there is. A dividend-day is exempt from
   it, as argued above. */
 where coalesce(receipt_base, base_amount) >= @floor
    or is_dividend = 1
/* GROUPED BY A REAL COLUMN OF `converted`, NOT BY A SELECT ALIAS. The version
   this replaces wrote `GROUP BY month` over an alias of the same name — safe by
   accident, because no table in the query has a `month` column, and AGENTS.md
   records that the accident is the dangerous half: "`GROUP BY` prefers an INPUT
   column name to an output one, in BOTH dialects", and on SQLite it is silent. */
group by month
having sum(base_amount) > 0
order by month desc
