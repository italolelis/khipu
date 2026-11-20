-- How much of this scope's spending has no category. SQLite.
--
-- ONE QUERY FOR TWO CALLERS, REPLACING TWO THAT HAD ALREADY DRIFTED.
-- `src/lib/onboarding.ts` ran `COUNT(*)` twice — once with the category
-- predicate and once without — to get a completion fraction;
-- `src/lib/signals.ts` ran a THIRD, close but not identical, adding
-- `COALESCE(SUM(ABS(amount)), 0)` to word a warning. Three statements over one
-- predicate is how one of them ends up short a clause the others have; this is
-- the one statement all three questions are asked of.
--
-- OVER `transaction_allocations`, NOT `transactions`, for the reason every
-- other read of this view gives: a split payment contributes one row per
-- part, and a split transaction's own `category_id` is deliberately null
-- because the parts carry the categories — reading the table instead would
-- count every split as unfinished work regardless of whether its parts are
-- filed.
--
-- `count(*)` AND THE CONDITIONAL SUM ARE THE SAME SHAPE FOR THE SAME REASON:
-- SQLite has no boolean, so `category_id is null` is folded into `1`/`0`
-- rather than counted with a `FILTER` clause, which is standard SQL but not
-- SQLite's.
--
-- A TOP-UP INTO A BROKER WITH NO CATEGORY IS NOT UNFILED. `./monthly-spend.sql`
-- files it as "Into <broker>", in the invest bucket, from the account at the
-- other end — so counting it here called the same euros saving on Cashflow and
-- unexplained spending on Insights. Found in testing on a first exchange
-- deposit: no rule named the exchange, because none needs to.
select
  count(*) as "spendRows",
  sum(case when unfiled then 1 else 0 end) as "uncategorised",
  coalesce(sum(case when unfiled then abs(amount) else 0 end), 0)
    as "uncategorisedAmount"
from (
  select
    t.amount,
    t.category_id is null and not exists (
      select 1 from accounts peer
       where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
         and peer.kind in ('brokerage', 'pension')
    ) as unfiled
  /* `movement` IS NOT ON THE ALLOCATIONS VIEW, so it is joined back from the
     transaction each part belongs to — one primary-key lookup per allocation, the
     transaction the view itself is built from. Adding it to the view instead would
     be a migration of both dialects' view bodies for one predicate. */
  from (
    select al.*, tx.movement
      from transaction_allocations al
      join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
  ) t
  where t.user_id = @userId
    and t.is_internal = 0
    and t.amount < 0
    -- A SHARE TRADE HAS NO CATEGORY LINE HERE. `./monthly-spend.sql` folds a month's trades into one net
    -- investing figure (buys minus sells, carried); a categorised buy counted whole would put the gross
    -- purchase back in. The predicate is the same in all three spend files.
    and coalesce(t.movement, '') <> 'trade'
    -- A DIVIDEND, ITS REVERSAL AND ITS WITHHOLDING TAX ARE INCOME (see `./monthly-income.sql`), never spend.
    and not (
      lower(t.description) like 'dividend%'
      and lower(t.description) not like 'dividend tax%'
      and lower(t.description) not like 'dividend reinvest%'
      and t.movement is null
    )
    and not (lower(t.description) like 'dividend tax%' and t.movement is null)
    -- A broker's own Deposit or Withdrawal is the owner moving own money, not spending;
    -- see `./monthly-spend.sql`, whose predicate this repeats.
    and not exists (
      select 1 from accounts a
       where a.id = t.account_id and a.user_id = t.user_id
         and coalesce(a.institution, '') in (select value from json_each(@brokers))
         and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')
    )
) spend
