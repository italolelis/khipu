-- The uncategorised, non-internal tail, for the AI grouping flows. Postgres.
--
-- `is_internal = false` RATHER THAN `= 0`, which is AGENTS.md's trap the other
-- way round: `is_internal` is a real `boolean` here, and `boolean = integer`
-- has no operator at all — a hard error, not a wrong answer. The SQLite copy
-- of this file compares against the literal `0` for the same predicate.
select
  t.id, t.counterparty, t.description, t.amount
from transactions t
where t.user_id = $1
  and t.category_id is null
  and t.is_internal = false
  -- Already filed as saving by `./monthly-spend.sql`; see `./uncategorised-spend.sql`.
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
order by t.id
