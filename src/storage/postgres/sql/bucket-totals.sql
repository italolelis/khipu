-- The signed sum of non-internal rows per (Bucket, currency). Postgres.
--
-- The SQLite copy carries the argument. `$1` user; `is_internal = false` because
-- the column is a real `boolean`; `sum` is cast to `float8` so the driver hands
-- back a number whatever the column type is.
with q as (
  select
    coalesce(c.bucket, 'uncategorised') as bucket_name,
    t.currency as currency_code,
    t.amount as amount
  from transactions t
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
  where t.user_id = $1 and t.is_internal = false
)
select bucket_name as "bucket", currency_code as "currency", sum(amount)::float8 as "sum"
from q
group by bucket_name, currency_code
