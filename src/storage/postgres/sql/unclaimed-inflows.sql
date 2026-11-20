-- Inflows nothing has claimed, newest first, for the equity link picker. Postgres.
--
-- The SQLite copy carries the argument: why unclaimed only, why the claim is
-- read from the allocations view rather than re-derived, why the test is on the
-- kind rather than on a particular claimer, why both the internal flag and the
-- peer id are checked, where the currency comes from, what the cap is for, and
-- why the ordering ends in the transaction id.
--
-- TWO THINGS DIFFER.
--
-- ONE, `$1` FOR `@userId`.
--
-- TWO, `a.is_internal = false` AND NOT `= 0`. The allocations view projects
-- `t.is_internal`, so it is a real `boolean` here and an `integer` on SQLite —
-- and `= 0` is `operator does not exist: boolean = integer` rather than a
-- slightly wrong answer. Note that the view is an ordinary migration here, where
-- on SQLite it is created by the detect-stale-and-replace machinery in
-- `src/db/allocations.ts`; ADR-0004 records why, and the consequence for this
-- file is only that the column keeps the type the base table gave it.
--
-- NO CAST ON `a.amount`. It is `double precision` here against `real` there, and
-- both drivers return it as a number. There is no aggregate in this query, so
-- nothing widens to `bigint`.
select
  a.transaction_id                              as "id",
  a.date                                        as "date",
  a.amount                                      as "amount",
  t.currency                                    as "currency",
  coalesce(a.description, a.counterparty, '')   as "description"
from transaction_allocations a
join transactions t on t.id = a.transaction_id and t.user_id = a.user_id
where a.user_id = $1
  and a.claimed_by_kind is null
  and a.is_internal = false
  and a.transfer_peer_account_id is null
  and a.amount > 0
order by a.date desc, a.transaction_id desc
limit 200
