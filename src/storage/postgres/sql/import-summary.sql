-- How many Statements this scope has imported, ever, and when the newest one
-- landed. Postgres.
--
-- The SQLite copy carries the argument for why `file_name is not null` is what
-- makes this a count of Statements rather than of runs.
--
-- `::int` ON THE COUNT, NOT ON THE `max`. `count(*)` is `bigint` here and `pg`
-- returns a `bigint` as a STRING, so without the cast a first-run reader would
-- get `{ statements: "0" }` and `String(reading.statements)` would still print
-- "0" — the bug that hides until something compares the figure as a number
-- rather than printing it. `max(ran_at)` preserves `integer`, which needs no
-- cast for the reason `./next-category-sort-order.sql` states in full.
select
  count(*)::int as "statements",
  max(ran_at)    as "lastStatement"
from imports
where user_id = $1
  and file_name is not null
