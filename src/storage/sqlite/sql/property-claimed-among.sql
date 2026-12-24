-- Which of these Transactions a Property has claimed (#58). SQLite.
--
-- Read from the allocations view, so the claim is the one derivation every other
-- consumer reads: a cost, an instalment or a loan event, on the whole payment or on
-- one split of it. `distinct` because a split payment has one row per allocation.
-- Property only: a Grant's claim (an equity payout) is no reason to refuse a
-- Work expense, which is a purchase.
--
-- The ids arrive as JSON text because `better-sqlite3` binds scalars only; see
-- `./allocations-by-id.sql`. An empty list is `[]` and yields no rows.
select distinct transaction_id as "id"
from transaction_allocations
where user_id = @userId
  and claimed_by_kind = 'property'
  and transaction_id in (select value from json_each(@transactionIds))
order by transaction_id
