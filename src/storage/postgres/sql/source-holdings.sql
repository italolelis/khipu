-- Every position a user holds in the accounts belonging to one source. Postgres.
--
-- The SQLite copy carries every argument: why the join is on `source_key` and
-- not on an account-id prefix, why the tenancy predicate is on both sides of
-- the join, why the `LIKE` pattern is bound, and why there is deliberately no
-- `ORDER BY`.
--
-- ONE THING DIFFERS AND IT IS ONLY THE PLACEHOLDERS. No count, no sum and no
-- grouping here, so none of the three divergences that need a cast or a
-- re-derivation arise. `shares` is `double precision`, which `pg` parses as a
-- number — ADR-0004's refusal to make money `numeric` is what keeps that true.
select
  h.name    as "name",
  h.isin    as "isin",
  h.shares  as "shares"
from holdings h
join accounts a
  on a.id = h.account_id
 and a.user_id = h.user_id
where h.user_id = $1
  and a.source_key like $2
