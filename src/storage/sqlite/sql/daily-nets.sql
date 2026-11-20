-- Every day a set of accounts moved, summed and counted, oldest first.
-- SQLite.
--
-- THE GRAIN IS THE DAY, NOT THE ROW. A transaction carries a date and no
-- time, so two rows sharing one have no order to sum in — `group by date`
-- collapses that rather than asking which arrived first, which is exactly
-- what `lib/balances.ts` § reachesTheOpening needs: a running balance walked
-- day by day, not row by row.
--
-- THE ACCOUNT SET IS BOUND AS JSON, as `./transaction-currencies.sql` binds
-- one the same way, for the same reason.
--
-- NO ALIAS SHADOWS AN INPUT COLUMN, so the `group by date` trap AGENTS.md
-- records — SQLite preferring an input column to an output one — does not
-- apply here: `date` is the raw column, not a derived expression wearing its
-- name.
select
  t.date          as "date",
  sum(t.amount)   as "net",
  count(*)        as "n"
from transactions t
where t.user_id = @userId
  and t.account_id in (select value from json_each(@accountIds))
group by t.date
order by t.date asc
