-- Every share movement stored against a set of accounts, oldest first. Postgres.
--
-- The SQLite copy carries the arguments: why the importer reads these back at
-- all, why the ordering tie-break is load-bearing, and what makes a row a share
-- movement.
--
-- THE ACCOUNT SET IS A REAL ARRAY HERE, WHICH IS THE DIVERGENCE. `= any($2)`
-- over a bound `text[]` is the native idiom and needs no subquery; SQLite has
-- no array type and reaches the same answer through `json_each` over a JSON
-- string. This is what ADR-0004 means when it says a port promises the answer
-- and each adapter reaches it its own way — transliterating the `json_each`
-- here would work and would be the wrong artifact to hand `sqlc`.
--
-- AN EMPTY ARRAY RETURNS NO ROWS, identically to the SQLite copy: `x = any('{}')`
-- is false, never null and never true. That is the safe direction, and the
-- reason is in the other file.
--
-- NO CAST IS NEEDED ANYWHERE HERE. `quantity`, `price_per_share` and `amount`
-- are all `double precision`, which `pg` parses as numbers, and nothing is
-- counted or summed — so neither the `bigint`-as-a-string trap nor the
-- grouping divergence arises.
select
  t.security_id     as "securityId",
  t.account_id      as "accountId",
  t.date            as "date",
  t.quantity        as "quantity",
  t.price_per_share as "pricePerShare",
  t.amount          as "amount",
  t.description     as "description"
from transactions t
where t.user_id = $1
  and t.account_id = any($2)
  and t.security_id is not null
  and t.quantity is not null
order by t.date, t.id
