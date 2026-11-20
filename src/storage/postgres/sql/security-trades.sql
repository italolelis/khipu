-- Every trade this scope has made, oldest first. Postgres.
--
-- The SQLite copy carries the argument: why there is no join to `securities`
-- where the query this replaced had one, and why `t.id` breaks the tie on
-- `t.date` rather than leaving the order to the planner.
--
-- ONE THING DIFFERS, AND IT IS THE PLACEHOLDER. `$1` for `@userId`. Nothing
-- here is aggregated and nothing is a boolean, so none of the other recorded
-- divergences reach this statement — `quantity`, `amount` are `double
-- precision` and arrive as numbers on both adapters, and the text columns
-- arrive as strings.
select
  t.date        as "date",
  t.security_id as "securityId",
  t.account_id  as "accountId",
  t.quantity    as "quantity",
  t.amount      as "amount",
  t.currency    as "currency",
  -- Read only to tell a Reward from a purchase: `lib/rewards.ts`.
  t.description     as "description",
  t.price_per_share as "pricePerShare",
  -- `trade` | `transfer` | null: `lib/lots.ts` refuses a transfer out as no sale.
  t.movement        as "movement"
from transactions t
where t.user_id = $1
  and t.security_id is not null
  and t.quantity is not null
  and t.quantity <> 0
order by t.date, t.id
