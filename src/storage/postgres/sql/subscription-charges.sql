-- Every charge already attached to a subscription, oldest first. Postgres.
--
-- The SQLite copy carries the argument: why this reads `transactions` directly
-- rather than a view, why there is no aggregation to trip either dialect trap,
-- and why `proposals()` reuses this same read for its "already tracked" set.
--
-- `$1` FOR `@userId` IS THE WHOLE DIFFERENCE. No cast is needed anywhere in
-- this query: `subscription_id` is compared with `is not null`, not counted,
-- and every other column is returned as the driver parses it.
select
  t.subscription_id as "subscriptionId",
  t.id              as "id",
  t.date            as "date",
  t.amount          as "amount",
  t.currency        as "currency",
  t.description     as "description",
  t.counterparty    as "counterparty",
  t.category_id     as "categoryId",
  t.account_id      as "accountId"
from transactions t
where t.user_id = $1
  and t.subscription_id is not null
order by t.date
