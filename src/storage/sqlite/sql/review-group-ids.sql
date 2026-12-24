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
  /* A SHARE TRADE IS NOT UNFILED WORK. Cashflow folds a trade by its movement and ignores its
     Category, so filing one changes no figure — and the review queue offered an income
     Category for a sale. A row that carries a quantity of shares is the same thing when
     its adapter did not say `trade` and no money left: its proceeds are never income. A PAYMENT
     with a quantity stays (a bank debit a crypto export matched to a coin): spending counts
     it, so it has to be findable and fileable. A coupon names an ISIN and moves none.
     Every copy of this predicate has the clause. */
  and coalesce(t.movement, '') <> 'trade'
  and (t.quantity is null or t.amount < 0)
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) = @merchantKey
  and t.currency = @currency
order by t.id
