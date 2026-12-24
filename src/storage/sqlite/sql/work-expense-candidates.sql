-- The debits of a Tax year that no Work expense row accounts for yet (#62). SQLite.
--
-- WHAT THE PROPOSAL RUN MAY SEND A MODEL, as the database decides it so the count on the
-- Assist and the rows of a run are one predicate, not two that could drift:
--   * a purchase: money out, and not an internal transfer or a share trade;
--   * dated in the Tax year (the date is a plain YYYY-MM-DD, so a range compare is exact);
--   * with NO `work_expenses` row in ANY state. A confirmed one is already a Work expense, a
--     rejected one is a memory that must never be offered again, a waiting one has been
--     answered, and a `screened` one was sent and the model named nothing: all four are "sent
--     before", and a Transaction is sent at most once;
--   * not claimed by a Property (read from the allocations view, the one derivation of the
--     claim, as `./property-claimed-among.sql`). A split payment has one allocation per part,
--     so a payment any part of which a Property claimed is left out whole, which is the
--     refusal a confirm would meet anyway.
--
-- `count(*) over ()` is the number of ALL candidates, evaluated before the limit, so one read
-- gives the rows of a run and the count the Assist states. Oldest first and by id, so a run
-- that stops at its cap leaves the later purchases for the next press in a fixed order.
select
  t.id as "id",
  t.date as "date",
  t.counterparty as "merchant",
  t.description as "description",
  t.amount as "amount",
  t.currency as "currency",
  c.name as "category",
  count(*) over () as "total"
from transactions t
left join categories c on c.id = t.category_id and c.user_id = t.user_id
where t.user_id = @userId
  and t.date >= @from and t.date <= @to
  and t.amount < 0
  and t.is_internal = 0
  and coalesce(t.movement, '') <> 'trade'
  and not exists (
    select 1 from work_expenses w where w.user_id = t.user_id and w.transaction_id = t.id
  )
  and not exists (
    select 1 from transaction_allocations al
     where al.user_id = t.user_id and al.transaction_id = t.id and al.claimed_by_kind = 'property'
  )
order by t.date, t.id
limit @limit
