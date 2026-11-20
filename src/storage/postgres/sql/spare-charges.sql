-- Outflows no part of the app has claimed, with the parent's currency. Postgres.
--
-- The SQLite copy carries the shared argument: why there is one definition of
-- "money that is still spare" rather than two, what each clause defends
-- against, why the join is for the currency and the subscription, and why `id`
-- is the transaction's rather than the allocation's.
--
-- THREE THINGS DIFFER.
--
-- ONE, `$1` AND `$2`. The placeholder syntax.
--
-- TWO, `t.is_internal = false` AND NOT `= 0`. `integer` on SQLite, a real
-- `boolean` here, and `= 0` is `operator does not exist: boolean = integer`
-- rather than a slightly wrong answer.
--
-- THREE, `limit $2` TAKES A NULL AND MEANS EVERY ROW. Postgres documents a null
-- LIMIT as equivalent to `LIMIT ALL`, so "no cap" needs no expression at all —
-- where SQLite raises a datatype error on `limit null` and its copy coalesces to
-- a negative bound instead. The payment matcher passes null, and it must: a
-- charge it cannot see is an instalment reported as unlinked, and an instalment
-- marked paid with no link leaves that money counted twice.
--
-- NO CAST ANYWHERE, and it is worth saying which columns that rests on.
-- `t.amount` is `double precision`, `t.transaction_id`, `t.allocation_id` and
-- `p.id` are `int4`, and `account_id`, `category_id` and `currency` are text —
-- so every one arrives as the JavaScript type the port declares. The `::int`
-- that `./claim-counts.sql` needs is about `bigint`, which nothing aggregated
-- here produces because nothing here is aggregated.
select
  t.transaction_id as "id",
  t.date           as "date",
  t.amount         as "amount",
  p.currency       as "currency",
  t.description    as "description",
  t.counterparty   as "counterparty",
  t.category_id    as "categoryId",
  t.account_id     as "accountId"
from transaction_allocations t
join transactions p on p.id = t.transaction_id and p.user_id = t.user_id
where t.user_id = $1
  and t.claimed_by_kind is null
  and p.subscription_id is null
  and t.transfer_peer_account_id is null
  and t.is_internal = false
  and t.security_id is null
  and t.amount < 0
-- Fully ordered, because the LIMIT makes the tie-break decide which rows come
-- back. NULLs sort LAST here and FIRST on SQLite, hence the coalesce.
order by t.date desc, t.transaction_id desc, coalesce(t.allocation_id, -1) desc
limit $2
