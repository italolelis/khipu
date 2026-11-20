-- Every charge already attached to a subscription, oldest first. SQLite.
--
-- ONE READ FOR EVERY SUBSCRIPTION, GROUPED BY THE CALLER. `listSubscriptions`
-- folds these onto every row it holds in memory instead of querying once per
-- subscription — the same N+1 `TrancheWrites.list()` avoids for grants.
--
-- NO JOIN, NO AGGREGATION. `subscription_id` is a column of `transactions`
-- itself, so this is a plain scan and neither AGENTS.md trap — the alias
-- games in `GROUP BY`/`HAVING`, the `bigint`-as-string cast — has anything to
-- attach to.
--
-- `proposals()` REUSES THIS SAME READ to build its "already tracked" set: a
-- transaction with a `subscriptionId` here is spoken for, whichever
-- subscription it belongs to, which is a cheaper and more honest test than
-- re-deriving "claimed" from the detector's own key.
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
where t.user_id = @userId
  and t.subscription_id is not null
order by t.date
