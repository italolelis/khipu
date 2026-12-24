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
  /* A SHARE TRADE IS NOT UNFILED WORK. Cashflow folds a trade by its movement and ignores its
     Category, so filing one changes no figure — and the review queue offered an income
     Category for a sale. A row that carries a quantity of shares is the same thing when
     its adapter did not say `trade` and no money left: its proceeds are never income. A PAYMENT
     with a quantity stays (a bank debit a crypto export matched to a coin): spending counts
     it, so it has to be findable and fileable. A coupon names an ISIN and moves none.
     Every copy of this predicate has the clause. */
  and coalesce(t.movement, '') <> 'trade'
  and (t.quantity is null or t.amount < 0)
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) = $2
  and t.currency = $3
order by t.id
