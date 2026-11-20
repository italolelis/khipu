-- The date of the earliest transaction in each of a set of accounts. SQLite.
--
-- FOR GOAL PACE: a Funding source that began inside the pace window must be
-- divided by the months it has existed (`lib/goals/pace.ts`). ANY transaction
-- counts, a debit or a trade included, because the history began with it, not
-- with the first credit. An account with no rows is not returned.
--
-- THE ACCOUNT SET IS BOUND AS JSON, as `./daily-nets.sql` binds one. The grouped
-- column is named in full (`t.account_id`), never by the output alias: a bare
-- `GROUP BY` name binds an input column first on both dialects.
select
  t.account_id as "accountId",
  min(t.date)  as "date"
from transactions t
where t.user_id = @userId
  and t.account_id in (select value from json_each(@accountIds))
group by t.account_id
order by t.account_id
