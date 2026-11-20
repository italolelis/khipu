-- Health counters for the status bar, for one user. Postgres.
--
-- `$1` FOUR TIMES, WHICH POSTGRES ALLOWS AND SQLITE DOES NOT. The SQLite copy
-- uses a named parameter to bind one value once; here the same placeholder can
-- simply be repeated. This is the difference ADR-0004 means by "two files per
-- query regardless".
--
-- `::int` IS NOT DECORATION AND EVERY COUNT IN EVERY POSTGRES QUERY NEEDS IT.
-- `count(*)` is `bigint`, and `pg` hands a `bigint` back to JavaScript as a
-- STRING, because a 64-bit integer does not fit a double. So without the cast
-- this adapter returns `{ transactions: "41" }` where SQLite returns
-- `{ transactions: 41 }` — two adapters answering the same question with
-- different types, which ADR-0004 calls "the one thing a port exists to
-- prevent" and is the reason it refused `numeric` money columns.
--
-- THE CAST LIVES HERE RATHER THAN IN A MAPPER, deliberately. A `Number()` in
-- the adapter would fix this query and not the next one, and the acceptance
-- criterion is that the adapters "return rows that structurally satisfy the
-- interfaces, with no mapping layer". `int` rather than `bigint` because a
-- count that overflows a 32-bit integer is two billion transactions, and an
-- installation with two billion transactions has a different problem.
select
  (select count(*)::int from transactions where user_id = $1) as "transactions",
  (select count(*)::int from periods      where user_id = $1) as "periods",
  (select count(*)::int from accounts     where user_id = $1) as "accounts",
  (select count(*)::int from rules        where user_id = $1) as "rules"
