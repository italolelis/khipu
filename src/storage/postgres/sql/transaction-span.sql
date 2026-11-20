-- The window this scope's whole transaction history covers. Postgres.
--
-- The SQLite copy carries the argument: why the hero needs this over a bare
-- count, why MIN/MAX over one indexed column rather than two ORDER BY reads,
-- and why both null together is the honest answer for a scope with nothing
-- imported rather than a missing row.
--
-- NO `::int` HERE. `date` is text on both dialects (`YYYY-MM-DD`, never a
-- timestamp — `src/domain/transactions.ts` says so), so MIN/MAX return the
-- same shape `pg` needs no cast to parse correctly, unlike every `count(*)` in
-- this directory.
select
  min(t.date) as "first",
  max(t.date) as "last"
from transactions t
where t.user_id = $1
