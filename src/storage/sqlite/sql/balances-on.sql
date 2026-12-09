-- The balance stored for each account in a set on one day (#85). SQLite.
--
-- `balances_account_date` is unique on (account_id, date), so at most one row per account. The
-- API side of a comparison reads the figure the API Route recorded on the day the reader synced.
select
  b.account_id as "accountId",
  b.balance    as "balance"
from balances b
where b.user_id = @userId
  and b.date = @day
  and b.account_id in (select value from json_each(@accountIds))
order by b.account_id
