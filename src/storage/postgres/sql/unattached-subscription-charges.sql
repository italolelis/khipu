-- Charges the manual attach picker may offer, newest first. Postgres.
--
-- The SQLite copy carries the argument: why this is not `spare-charges.sql`
-- with a different WHERE clause, why a claimed charge is still excluded here
-- even though this is the manual picker, and why outflows and unattached rows
-- are both required.
--
-- `$1` TO `$4` FOR `@userId`, `@limit`, `@afterDate` AND `@afterId`. Only the
-- keyset pair is cast: `claimed_by_kind` is text on both dialects and there is no
-- aggregate in this query for a `bigint` to hide behind.
select
  t.id            as "id",
  t.date          as "date",
  t.amount        as "amount",
  t.currency      as "currency",
  t.description   as "description",
  t.counterparty  as "counterparty"
from transactions t
where t.user_id = $1
  and t.subscription_id is null
  and t.amount < 0
  and not exists (
    select 1 from transaction_allocations a
     where a.transaction_id = t.id and a.user_id = t.user_id
       and a.claimed_by_kind is not null
  )
  -- The keyset form (khipu-private#253): strictly after (date, id) in the list's own order.
  -- `$3` and `$4` are cast because Postgres cannot infer a type from `is null`.
  and ($3::text is null
       or t.date < $3
       or (t.date = $3 and t.id < $4::int))
order by t.date desc, t.id desc
limit $2
