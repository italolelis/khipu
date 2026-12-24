-- Every account this scope owns, with everything `/accounts` computes from a
-- join. Postgres.
--
-- The SQLite copy carries the argument: why five correlated subqueries and
-- not a join, and why `balance`/`balanceAsOf` are the reported figure and
-- never the derived one.
--
-- `::int` ON THE TRANSACTION COUNT AND NOWHERE ELSE. `count(*)` is `bigint`
-- and `pg` returns a `bigint` as a STRING; `max(i.ran_at)` and `max(t.date)`
-- preserve their column's own type and need no cast — the trap is specific
-- to `count` and `sum`, not to every aggregate.
select
  a.id                as "id",
  a.name              as "name",
  a.kind              as "kind",
  a.currency          as "currency",
  a.institution       as "institution",
  a.external_id       as "externalId",
  a.source_key        as "sourceKey",
  a.ownership_share   as "ownershipShare",
  (select count(*)::int from transactions t
    where t.account_id = a.id and t.user_id = a.user_id)      as "transactions",
  (select max(t.date) from transactions t
    where t.account_id = a.id and t.user_id = a.user_id)      as "lastActivity",
  (select b.balance from balances b
    where b.account_id = a.id order by b.date desc limit 1)   as "balance",
  (select b.date from balances b
    where b.account_id = a.id order by b.date desc limit 1)   as "balanceAsOf",
  (select max(i.ran_at) from imports i
    where i.user_id = a.user_id
      and (i.account_id = a.id or i.source = a.institution))  as "lastImport",
  (select i.file_name from imports i
    where i.user_id = a.user_id
      and (i.account_id = a.id or i.source = a.institution)
    order by i.ran_at desc limit 1)                           as "lastImportFile"
from accounts a
where a.user_id = $1
order by a.name
