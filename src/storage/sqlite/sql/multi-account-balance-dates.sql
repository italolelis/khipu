-- How many days this scope has more than one balance snapshot. SQLite.
--
-- SCOPED INSIDE THE SUBQUERY, NOT ONLY IN THE OUTER READ.
-- `../../domain/reporting.ts` § multiAccountBalanceDates carries the failure
-- this defends against: unscoped, `HAVING COUNT(*) > 1` was satisfied by two
-- DIFFERENT users each snapshotting one account on the same day, and the
-- net-worth trend unlocked on data that did not exist. The predicate has to be
-- on the inner `GROUP BY`, because the outer read only ever sees how many
-- dates survived it.
--
-- `date` IS A REAL COLUMN OF `balances`, so neither of AGENTS.md's `GROUP
-- BY`/`HAVING` traps has an alias to mis-resolve to here — there is nothing
-- projected in the inner query but the column itself.
--
-- `count(*)` NEEDS NO CAST HERE: SQLite's `count` is already an integer.
select count(*) as "n"
from (
  select date from balances
   where user_id = @userId
   group by date
  having count(*) > 1
) multi
