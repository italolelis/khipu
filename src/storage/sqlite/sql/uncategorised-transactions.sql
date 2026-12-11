-- The uncategorised, non-internal tail, for the AI grouping flows. SQLite.
--
-- `is_internal = 0` IS THE LITERAL AND NOT A BOUND PARAMETER, because this
-- query only ever asks for one answer: it is not a filter a caller chooses,
-- so there is nothing to bind. AGENTS.md's trap about this column is about a
-- BOUND boolean disagreeing across dialects (`integer` here, real `boolean` on
-- Postgres) — a literal `0` has no such ambiguity in SQLite.
--
-- ORDERED BY `id`, so the two adapters return the same rows in the same
-- sequence for `src/lib/ai/actions.ts`'s merchant grouping, which folds them
-- in a `Map` and would otherwise depend on whichever order each server
-- happened to produce.
select
  t.id, t.counterparty, t.description, t.amount
from transactions t
where t.user_id = @userId
  and t.category_id is null
  and t.is_internal = 0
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
