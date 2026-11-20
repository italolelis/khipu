-- How far back one source's history reaches for a user, or null. Postgres.
--
-- The SQLite copy carries the arguments: why the null is not coalesced, why an
-- aggregate with no `GROUP BY` always returns exactly one row, and why the
-- `LIKE` pattern is bound.
--
-- `min` OVER `text` IS `text` HERE, NOT A `bigint`, so this is one of the few
-- aggregates in the pair that needs no cast — the trap `./counts.sql` describes
-- is specific to `count` and to sums over integers. Dates are stored as text on
-- both adapters (`src/db/schema.pg.ts` says why), so `min` is a string
-- comparison and `YYYY-MM-DD` sorts correctly as one.
select min(t.date) as "d"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = $1
  and a.source_key like $2
