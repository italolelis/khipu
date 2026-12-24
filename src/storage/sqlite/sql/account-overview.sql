-- Every account this scope owns, with everything `/accounts` computes from a
-- join: transaction count, last activity, the newest reported balance and the
-- last import that touched it. SQLite.
--
-- FIVE CORRELATED SUBQUERIES REPLACE THE SAME FIVE A CALLER USED TO WRITE BY
-- HAND, verbatim, in a `scope.db.$client.prepare` call in
-- `src/lib/accounts.ts`. Moving them here changes nothing about the shape —
-- it makes the shape a file `sqlc` can be pointed at, which is the whole of
-- what this ticket buys.
--
-- FIVE SUBQUERIES RATHER THAN A JOIN, deliberately. A LEFT JOIN from
-- `accounts` to `transactions` would fan out one row per transaction before
-- the balance and import subqueries ever ran against it, multiplying both.
-- Five aggregates each scoped to the outer row is the shape that keeps every
-- answer honest on its own.
--
-- `balance`/`balanceAsOf` ARE THE REPORTED FIGURE, NEVER THE DERIVED ONE.
-- `src/lib/balances.ts` sums transactions for a source that states no
-- balance at all, and that arithmetic reads a different set of rows than
-- this query does — it is layered on top of this result by the caller, never
-- inside it.
--
-- `lastImport`/`lastImportFile` MATCH ON THE ACCOUNT OR ON ITS INSTITUTION,
-- because an import audit row is written once per SOURCE and not once per
-- account: a bunq sync touches four sub-accounts from one row naming the
-- institution and no particular one of them.
select
  a.id                as "id",
  a.name              as "name",
  a.kind              as "kind",
  a.currency          as "currency",
  a.institution       as "institution",
  a.external_id       as "externalId",
  a.source_key        as "sourceKey",
  a.ownership_share   as "ownershipShare",
  (select count(*) from transactions t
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
where a.user_id = @userId
order by a.name
