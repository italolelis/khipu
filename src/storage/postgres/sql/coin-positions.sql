-- Coin positions, derived from every crypto transaction a user has. Postgres.
--
-- The SQLite copy carries the arguments: why the position is derived rather
-- than accumulated, why `cost` is `sum(-amount)`, why the `GROUP BY` names the
-- input column, why the `HAVING` repeats the expression, and why the test is
-- `<> 0` rather than `> 0`.
--
-- THE `GROUP BY` AND THE `HAVING` ARE WHERE THIS QUERY WOULD HAVE BROKEN IF IT
-- HAD BEEN TRANSLITERATED, so both are worth restating. AGENTS.md records that
-- Postgres "binds the same column and then REFUSES the statement over whatever
-- else the expression reads" for a `GROUP BY` over an alias, and that it
-- "accepts no output alias in `HAVING` at all: `having amount > 0` is `column
-- "amount" does not exist`". Neither is a slightly wrong answer here; both are
-- errors. The query is written the way Postgres forces and SQLite accepts,
-- which is the direction that cannot diverge silently.
--
-- `sum` OVER `double precision` IS `double precision`, which `pg` parses as a
-- number. This is the case ADR-0004's refusal to make money `numeric` buys:
-- `sum` over `numeric` is `numeric`, and `pg` returns that as a STRING — so
-- these two figures would arrive as numbers from SQLite and strings from here,
-- and `quantity` would then be handed to arithmetic. `sum` over an INTEGER
-- column would be `bigint` and would need `::int`; neither column is one, which
-- is why there is no cast rather than a cast being forgotten.
select
  t.security_id     as "securityId",
  sum(t.quantity)   as "quantity",
  sum(-t.amount)    as "cost"
from transactions t
where t.user_id = $1
  and t.security_id like 'coin:%'
  and t.quantity is not null
group by t.security_id
having sum(t.quantity) <> 0
