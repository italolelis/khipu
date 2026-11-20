-- Allocations nothing has claimed, newest first, capped. Postgres.
--
-- The SQLite copy carries the shared argument: what this feeds, why it is per
-- allocation rather than per transaction, why "unclaimed" tests the kind for
-- null rather than naming one, why it deliberately does NOT exclude
-- subscriptions where `./spare-charges.sql` does, and what the ordering and the
-- cap are for.
--
-- TWO THINGS DIFFER.
--
-- ONE, `$1` AND `$2` FOR `@userId` AND `@limit`. The placeholder syntax, which
-- is the whole reason ADR-0004 accepts two files per query.
--
-- TWO, `is_internal = false` AND NOT `= 0`. `integer` on SQLite, a real
-- `boolean` here, and `= 0` is `operator does not exist: boolean = integer`
-- rather than a slightly wrong answer. `./claim-counts.sql` carries the note on
-- why one spelling for both files was available and rejected.
--
-- NO CAST ANYWHERE, AND THAT IS CHECKED RATHER THAN ASSUMED. Nothing here is
-- aggregated: `amount` is `double precision` and arrives as a number,
-- `transaction_id` and `allocation_id` are `int4` and arrive as numbers, the
-- text columns arrive as strings. The `::int` that every count in this
-- directory needs is about `bigint`, which no column in this statement is.
select
  transaction_id as "transactionId",
  allocation_id  as "splitId",
  date           as "date",
  amount         as "amount",
  description    as "description",
  counterparty   as "counterparty"
from transaction_allocations
where user_id = $1
  and claimed_by_kind is null
  and transfer_peer_account_id is null
  and is_internal = false
  and security_id is null
  and amount < 0
-- Fully ordered because the LIMIT makes the tie-break decide which rows come
-- back, not merely their sequence. See the SQLite copy, including why the null
-- allocation id is coalesced rather than ordered bare.
order by date desc, transaction_id desc, coalesce(allocation_id, -1) desc
limit $2
