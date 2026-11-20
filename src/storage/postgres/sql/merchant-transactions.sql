-- The rows that share one Transaction's merchant and Category. Postgres.
--
-- The SQLite copy carries the argument. `$1` user, `$2` transaction id;
-- `is not distinct from` is the null-safe `=` that SQLite spells `is`.
select t.id
from transactions t
join transactions me on me.id = $2 and me.user_id = t.user_id
where t.user_id = $1
  and t.category_id is not distinct from me.category_id
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description)))
    = lower(trim(coalesce(nullif(trim(me.counterparty), ''), me.description)))
order by t.id
