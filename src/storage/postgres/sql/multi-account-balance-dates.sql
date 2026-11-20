-- How many days this scope has more than one balance snapshot. Postgres.
--
-- The SQLite copy carries the argument: why the user id is scoped inside the
-- subquery rather than only in the outer read, and why neither `GROUP BY` nor
-- `HAVING` has an alias to mis-resolve to here.
--
-- TWO THINGS DIFFER. `$1` for `@userId`. And `count(*)::int` on the OUTER
-- read only: the inner `HAVING count(*) > 1` compares a `bigint` against an
-- integer literal, which Postgres coerces without a cast, and the value never
-- crosses into JavaScript — only the outer count does, which is what needs the
-- cast every count in this directory needs.
select count(*)::int as "n"
from (
  select date from balances
   where user_id = $1
   group by date
  having count(*) > 1
) multi
