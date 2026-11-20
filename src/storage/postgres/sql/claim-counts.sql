-- How many transactions each claimant of one kind has taken. Postgres.
--
-- The SQLite copy carries the shared argument and none of it is restated: why
-- the count comes off the view rather than off the cost rows, why it is
-- `distinct`, why the kind is bound rather than written out, and why the two
-- excluded shapes are excluded.
--
-- TWO THINGS DIFFER AND NEITHER IS COSMETIC.
--
-- ONE, `::int`. `count(distinct …)` is `bigint` here and `pg` hands a `bigint`
-- back to JavaScript as a STRING, because a 64-bit integer does not fit a
-- double. Without the cast this adapter returns `{ transactions: "3" }` where
-- SQLite returns `{ transactions: 3 }` — and the caller writes it into a Map
-- that a screen then adds up. `./counts.sql` carries the long version,
-- including why the cast is in the query rather than in a mapper.
--
-- TWO, `is_internal = false` AND NOT `= 0`. The column is `integer` on SQLite
-- and a real `boolean` here, and `= 0` is not a slightly wrong answer but a
-- hard error: `operator does not exist: boolean = integer`. SQLite would accept
-- `= false`, so one spelling for both files was available and was rejected —
-- each file should read as the dialect it is, so that a reader checking this one
-- against `\d transactions` sees the type the column has.
select
  claimed_by_id                       as "claimantId",
  count(distinct transaction_id)::int as "transactions"
from transaction_allocations
where user_id = $1
  and claimed_by_kind = $2
  and amount < 0
  and is_internal = false
group by claimed_by_id
order by claimed_by_id
