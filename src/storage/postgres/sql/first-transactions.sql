-- The date of the earliest transaction in each of a set of accounts. Postgres.
--
-- See `../../sqlite/sql/first-transactions.sql` for why Goal Pace wants it. THE
-- ACCOUNT SET IS A REAL ARRAY, matched with `= any($2)`; an empty array answers
-- no rows. `min(date)` is returned as the stored text, which sorts as a date.
select
  t.account_id as "accountId",
  min(t.date)  as "date"
from transactions t
where t.user_id = $1
  and t.account_id = any($2)
group by t.account_id
order by t.account_id
