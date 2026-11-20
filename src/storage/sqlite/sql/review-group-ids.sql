-- The Transactions of one Needs review group. SQLite.
--
-- THE SAME PREDICATE AND THE SAME MERCHANT EXPRESSION AS `./review-groups.sql`,
-- because settling a group must file exactly what the screen showed under that
-- name. The server finds the rows itself rather than trusting a list of ids from
-- the browser: a group can be thousands long, and `user_id` scopes the read
-- whatever the caller sends.
select t.id
from transactions t
where t.user_id = @userId
  and t.category_id is null
  and t.is_internal = 0
  and not exists (
    select 1 from transaction_splits ts
     where ts.transaction_id = t.id and ts.user_id = t.user_id
  )
  and not exists (
    select 1 from accounts peer
     where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
       and peer.kind in ('brokerage', 'pension')
  )
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) = @merchantKey
  and t.currency = @currency
order by t.id
