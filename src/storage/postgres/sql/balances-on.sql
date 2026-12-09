-- The balance stored for each account in a set on one day (#85). Postgres.
--
-- `balances_account_date` is unique on (account_id, date), so at most one row per account. The
-- API side of a comparison reads the figure the API Route recorded on the day the reader synced.
select
  b.account_id as "accountId",
  b.balance    as "balance"
from balances b
where b.user_id = $1
  and b.date = $3
  and b.account_id = any($2)
order by b.account_id
