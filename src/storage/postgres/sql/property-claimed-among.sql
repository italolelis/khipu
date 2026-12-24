-- Which of these Transactions a Property has claimed (#58). Postgres.
--
-- The SQLite copy carries the argument. Here the id list is a real array, which
-- `pg` serialises, and an empty one matches nothing.
select distinct transaction_id as "id"
from transaction_allocations
where user_id = $1
  and claimed_by_kind = 'property'
  and transaction_id = any($2::int[])
order by transaction_id
