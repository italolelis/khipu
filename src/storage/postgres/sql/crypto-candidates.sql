-- Transactions a crypto trade could already be represented by. Postgres.
--
-- The SQLite copy carries the history: `not like` is NULL rather than true for
-- an account with a null `source_key` — one somebody typed in — so such an
-- account's transactions were silently not candidates, and a coin bought from
-- one was created as a second debit beside the real one. Three-valued logic
-- behaves identically in both dialects, so both copies were wrong in the same
-- direction and by the same amount, and no parity check between them could see
-- it — khipu-private#176 lands the same `or a.source_key is null` on both files in one
-- change, which is the only way a fix here could ever be verified.
--
-- ONLY THE PLACEHOLDERS DIFFER. `t.id` is `integer` on both adapters — not a
-- `bigint` — so `pg` parses it as a number and no cast is needed; the trap
-- `./counts.sql` records is about `count` and about sums over integers, neither
-- of which appears here.
select
  t.id        as "id",
  t.date      as "date",
  t.amount    as "amount",
  t.currency  as "currency"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = $1
  and (a.source_key not like $2 or a.source_key is null)
