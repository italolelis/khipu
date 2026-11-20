-- The newest reported balance for every account this scope has one for.
-- Postgres.
--
-- Identical shape to the SQLite copy — no aggregate here is `count` or `sum`,
-- so neither the bigint-as-a-string trap nor a grouping divergence arises,
-- and `$1` is the only real difference.
select
  b.account_id as "accountId",
  b.date       as "date",
  b.balance    as "balance"
from balances b
where b.user_id = $1
  and b.date = (
    select max(b2.date) from balances b2
    where b2.account_id = b.account_id and b2.user_id = b.user_id
  )
