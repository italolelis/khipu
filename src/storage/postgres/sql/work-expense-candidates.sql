-- The debits of a Tax year that no Work expense row accounts for yet (#62). Postgres.
--
-- The SQLite copy carries the argument. THREE THINGS DIFFER: `$1..$4` for the named
-- parameters, `is_internal = false` (a real boolean here, and `= 0` is `boolean = integer`),
-- and `::int` on the window count, which is a `bigint` here that `pg` returns as a STRING.
select
  t.id as "id",
  t.date as "date",
  t.counterparty as "merchant",
  t.description as "description",
  t.amount as "amount",
  t.currency as "currency",
  c.name as "category",
  (count(*) over ())::int as "total"
from transactions t
left join categories c on c.id = t.category_id and c.user_id = t.user_id
where t.user_id = $1
  and t.date >= $2 and t.date <= $3
  and t.amount < 0
  and t.is_internal = false
  and coalesce(t.movement, '') <> 'trade'
  and not exists (
    select 1 from work_expenses w where w.user_id = t.user_id and w.transaction_id = t.id
  )
  and not exists (
    select 1 from transaction_allocations al
     where al.user_id = t.user_id and al.transaction_id = t.id and al.claimed_by_kind = 'property'
  )
order by t.date, t.id
limit $4
