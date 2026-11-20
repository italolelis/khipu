-- Outflows eligible for subscription detection, summed back to the whole
-- transaction. SQLite.
--
-- THE GRAIN IS THE TRANSACTION, AND THE AMOUNT IS ITS UNCLAIMED REMAINDER.
-- Both halves are load-bearing and they pull in opposite directions.
--
-- WHY READ THE VIEW AT ALL: a Property that has claimed a charge must stop
-- this detector offering it. The claim is derived in `transaction_allocations`
-- so a single rule serves the spending run rate and this query both, rather
-- than being spliced into three places and forgotten in one.
--
-- WHY SUM BACK TO THE PARENT: detection clusters on (merchant, PRICE). Taking
-- allocations as charges would turn one €1,400 transfer into a €400 row and a
-- €1,000 row — two price plateaus that never existed, a rhythm that reads as
-- two subscriptions, and a "price rise" the day somebody re-splits a payment.
-- Summed, an unsplit charge is its own amount, a fully claimed one falls out
-- on the `HAVING`, and a partly claimed one is one charge at the honest
-- remainder.
--
-- THE PARENT'S CATEGORY, NOT "THE LARGEST UNCLAIMED PART'S". A correlated
-- subquery deriving the latter was tried and cost 46,267ms on 10,000
-- transactions, because it re-runs the view's own three claim subqueries once
-- per group — measured against 6ms before and 14ms with it gone. It also had
-- no tie-break, so two equal parts gave a nondeterministic answer. `min(...)`
-- over the parent's own column is the whole fix.
--
-- `t.is_internal = 0`, NOT `= false`. See the Postgres copy: the allocations
-- view projects `transactions.is_internal`, so it is a real `boolean` there and
-- an `integer` here.
--
-- NEITHER `GROUP BY` NOR `HAVING` NAMES AN OUTPUT ALIAS, so neither of the two
-- AGENTS.md traps applies: `group by t.transaction_id` and
-- `having sum(t.amount) < 0` both reference a real column or a repeated
-- expression, and there is nothing for either dialect to prefer over the
-- other.
--
-- THE CATEGORIES JOIN IS USER-SCOPED ON BOTH SIDES, unlike the query this
-- replaced: `c.id = p.category_id` alone says nothing about whose category it
-- is, and `budget-lines.sql` sets the precedent for adding the second
-- predicate rather than trusting a globally-unique id.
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
where t.user_id = @userId
  and t.claimed_by_kind is null
  and t.transfer_peer_account_id is null
  and t.is_internal = 0
  and t.security_id is null
  and coalesce(c.bucket, '') != 'invest'
group by t.transaction_id
having sum(t.amount) < 0
order by "date"
