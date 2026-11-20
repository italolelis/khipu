-- Every trade this scope has made, oldest first. SQLite.
--
-- NO JOIN TO `securities`, WHICH THE QUERY THIS REPLACED HAD. `securities`
-- carries no `user_id` and this file's every other query is scoped by one, so
-- resolving the traded symbol happens in `src/lib/performance.ts` instead,
-- against `Securities.list()` — a shared, unscoped read already on the port.
-- Two ways to answer "what does this security trade as" is how one of them
-- goes stale; `src/lib/prices/sync.ts` already reaches for the same list for
-- the same reason.
--
-- `t.id` BREAKS THE TIE ON `t.date`, AND IT IS NOT DECORATION. `AGENTS.md`'s
-- own account of this query: a database can hold more than one fill on the
-- same instrument on the same day, and `buildLots` breaks a FIFO tie by the
-- order it is handed rows in. SQLite happened to return rowid order for the
-- query this replaced, which is exactly the kind of agreement a query planner
-- is not obliged to keep — the explicit `ORDER BY` is what makes it a
-- guarantee rather than an accident, and what lets the Postgres copy agree
-- without needing to.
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
where t.user_id = @userId
  and t.security_id is not null
  and t.quantity is not null
  and t.quantity <> 0
order by t.date, t.id
