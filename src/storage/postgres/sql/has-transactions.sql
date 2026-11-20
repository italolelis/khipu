-- Whether this scope has a single transaction. Postgres.
--
-- The SQLite copy carries the argument for `exists` over `count(*) > 0`, and
-- for why this is not a call to `./counts.sql`.
--
-- THE RETURN TYPE IS THE DIFFERENCE, AND IT IS A REAL ONE. `exists` is a
-- genuine `boolean` here and `pg` parses it to a JavaScript boolean; on SQLite
-- it is 0 or 1, because SQLite has no boolean type. So the two adapters coerce
-- in different places — this one not at all — and `store-parity.test.ts` asserts
-- the runtime type on whichever is configured rather than trusting either file.
--
-- NO `::int` HERE, WHICH IS THE POINT OF PREFERRING `exists`. Every `count(*)`
-- in this directory needs one, because `count` is `bigint` and `pg` returns a
-- `bigint` as a string; `exists` has no such problem.
select exists (
  select 1 from transactions t where t.user_id = $1
) as "any"
