-- The newest reported balance for every account this scope has one for.
-- SQLite.
--
-- ONE ROW PER ACCOUNT, using a correlated MAX rather than a window function,
-- to match `./account-overview.sql`'s idiom for the same figure at the
-- single-account grain. `balances_account_date` is unique on
-- `(account_id, date)`, so at most one row can equal the max per account and
-- there is nothing for a tie to resolve.
select
  b.account_id as "accountId",
  b.date       as "date",
  b.balance    as "balance"
from balances b
where b.user_id = @userId
  and b.date = (
    select max(b2.date) from balances b2
    where b2.account_id = b.account_id and b2.user_id = b.user_id
  )
