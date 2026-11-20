-- How much of this scope's spending has no category. Postgres.
--
-- The SQLite copy carries the argument: why one query answers both callers,
-- and why it reads `transaction_allocations` rather than `transactions`.
--
-- THREE THINGS DIFFER. `$1` for `@userId`. `is_internal = false` rather than
-- `= 0` — `integer` on SQLite, a real `boolean` here, and `= 0` is `operator
-- does not exist: boolean = integer`. And `::int` on the two integer sums:
-- `count(*)` and `sum` over the `1`/`0` case expression are both `bigint`
-- here, which `pg` returns to JavaScript as a STRING — the same trap every
-- count in this directory casts away. `sum(... abs(amount) ...)` needs no
-- cast: `abs` over `double precision` is `double precision`, and `sum` over
-- that stays `double precision`.
--
-- A TOP-UP INTO A BROKER WITH NO CATEGORY IS NOT UNFILED. `./monthly-spend.sql`
-- files it as "Into <broker>", in the invest bucket, from the account at the
-- other end — so counting it here called the same euros saving on Cashflow and
-- unexplained spending on Insights. Found in testing on a first exchange
-- deposit: no rule named the exchange, because none needs to.
select
  count(*)::int as "spendRows",
  sum(case when unfiled then 1 else 0 end)::int as "uncategorised",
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
  from (
    -- `movement` is not on the allocations view; joined back from the transaction each part belongs to.
    select al.*, tx.movement
      from transaction_allocations al
      join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
  ) t
  where t.user_id = $1
    and t.is_internal = false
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
         and coalesce(a.institution, '') = any($2)
         and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')
    )
) spend
