-- The signed sum of non-internal rows per (Bucket, currency). SQLite.
--
-- THE DRAWER'S BEFORE AND AFTER (`applyTransactionCategory`). It used to read
-- every transaction into the process and sum them there, twice per apply and once
-- per drawer open. The database sums them; the bucket is projected in a CTE and
-- grouped by its name (AGENTS.md § Persistence: `GROUP BY` prefers an input
-- column to an output alias). A row with no Category, or whose Category is gone,
-- is `uncategorised`. A currency is never summed into another.
with q as (
  select
    coalesce(c.bucket, 'uncategorised') as bucket_name,
    t.currency as currency_code,
    t.amount as amount
  from transactions t
  left join categories c on c.id = t.category_id and c.user_id = t.user_id
  where t.user_id = @userId and t.is_internal = 0
)
select bucket_name as "bucket", currency_code as "currency", sum(amount) as "sum"
from q
group by bucket_name, currency_code
