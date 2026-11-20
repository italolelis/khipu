-- What `sort_order` a newly created category should take. Postgres.
--
-- The SQLite copy carries the argument: why the `coalesce` is what makes the
-- first category of a fresh installation land at 1 rather than fail on a NOT
-- NULL constraint, why this is one read for two callers, and why it is not a
-- reservation.
--
-- NO `::int`, AND THE REASON IS WORTH STATING BECAUSE EVERY `count(*)` IN THIS
-- DIRECTORY NEEDS ONE. `max()` preserves its input type — `max(integer)` is
-- `integer`, which `pg` parses to a JavaScript number. It is `count` and `sum`
-- that widen an integer to `bigint`, and `pg` returns a `bigint` as a string.
-- So the absence of a cast here is a fact about `max`, not an omission: adding
-- one would be harmless and would teach the next reader that the cast is a ritual
-- rather than a consequence.
select coalesce(max(sort_order), 0) + 1 as "next"
  from categories
 where user_id = $1
