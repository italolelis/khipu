-- The Transactions of one Needs review group. Postgres.
--
-- The SQLite copy carries the argument. `$1` user, `$2` merchant key, `$3`
-- currency; `is_internal = false` because the column is a real `boolean`.
select t.id
from transactions t
where t.user_id = $1
  and t.category_id is null
  and t.is_internal = false
  and not exists (
    select 1 from transaction_splits ts
     where ts.transaction_id = t.id and ts.user_id = t.user_id
  )
  and not exists (
    select 1 from accounts peer
     where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
       and peer.kind in ('brokerage', 'pension')
  )
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) = $2
  and t.currency = $3
order by t.id
