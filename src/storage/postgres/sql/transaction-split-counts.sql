-- How many parts each split transaction divides into. Postgres.
--
-- The SQLite copy carries the argument: why this is one row per split
-- transaction rather than one per row in the whole history, and why the
-- GROUP BY names the input column rather than the output alias.
--
-- `count(*)::int` — see `./counts.sql` for why a bare count is cast in the
-- query. `count(*)` is `bigint` here and `pg` returns a `bigint` as a STRING,
-- so without the cast every entry in the split-count map would carry a string
-- for `parts` where SQLite's copy carries a number.
select
  ts.transaction_id as "transactionId",
  count(*)::int as "parts"
from transaction_splits ts
where ts.user_id = $1
group by ts.transaction_id
