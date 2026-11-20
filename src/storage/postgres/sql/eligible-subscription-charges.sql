-- Outflows eligible for subscription detection, summed back to the whole
-- transaction. Postgres.
--
-- The SQLite copy carries the argument: why the grain is the transaction and
-- the amount its unclaimed remainder, why the view is read at all, why the sum
-- runs back to the parent instead of taking allocations as charges, why the
-- category is the parent's `min(...)` rather than a correlated "largest
-- unclaimed part", and why neither `GROUP BY` nor `HAVING` names an alias.
--
-- TWO THINGS DIFFER.
--
-- ONE, `$1` FOR `@userId`.
--
-- TWO, `t.is_internal = false` AND NOT `= 0`. The allocations view projects
-- `transactions.is_internal`, which is a real `boolean` here and an `integer`
-- on SQLite — `= 0` is `operator does not exist: boolean = integer` rather
-- than a slightly wrong answer.
--
-- NO CAST ON `sum(t.amount)`. `amount` is `double precision` here against
-- `real` on SQLite and both drivers return a `sum` over it as a number; the
-- `bigint` trap is for `count(*)` and `sum` over an INTEGER column, neither of
-- which this query has.
select
  t.transaction_id     as "id",
  min(t.date)          as "date",
  sum(t.amount)         as "amount",
  min(p.currency)       as "currency",
  min(t.description)    as "description",
  min(t.counterparty)   as "counterparty",
  min(p.category_id)    as "categoryId",
  min(t.account_id)     as "accountId"
from transaction_allocations t
join transactions p on p.id = t.transaction_id and p.user_id = t.user_id
left join categories c on c.id = p.category_id and c.user_id = p.user_id
where t.user_id = $1
  and t.claimed_by_kind is null
  and t.transfer_peer_account_id is null
  and t.is_internal = false
  and t.security_id is null
  and coalesce(c.bucket, '') != 'invest'
group by t.transaction_id
having sum(t.amount) < 0
order by "date"
