-- What one account holds: three counts. Postgres.
--
-- The SQLite copy carries the argument for the double scoping. `::int` on
-- all three: every one is `count(*)`, `bigint` here and a string from `pg`
-- without the cast.
select
  (select count(*)::int from transactions where account_id = $2 and user_id = $1) as "transactions",
  (select count(*)::int from balances     where account_id = $2 and user_id = $1) as "balances",
  (select count(*)::int from holdings     where account_id = $2 and user_id = $1) as "holdings"
