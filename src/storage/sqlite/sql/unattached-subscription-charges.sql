-- Charges the manual attach picker may offer, newest first. SQLite.
--
-- NOT `spare-charges.sql` WITH A DIFFERENT WHERE CLAUSE. That query reads the
-- allocations view and excludes internal transfers and trades as well, because
-- it feeds two detectors that must never see them. This is the picker a reader
-- opens to attach ONE transaction to a subscription by hand, and it has always
-- read `transactions` directly rather than the view — a split payment is
-- offered as the one row a reader can actually pick, not as two halves neither
-- of which is the whole charge they remember paying.
--
-- CLAIMED CHARGES ARE STILL NOT OFFERED HERE. This is the manual picker, and it
-- used to list payments a Property had already taken as its own — so the
-- automatic detector refused to propose them while this picker offered the
-- same charge two clicks away, and attaching it here would have let a reader
-- override a claim that exists for a reason. The rule has to hold on every
-- path into a subscription, not only the automatic one.
--
-- OUTFLOWS ONLY (`amount < 0`) AND UNATTACHED ONLY (`subscription_id is
-- null`). An inflow is not a charge to attach, and a transaction already
-- pointing at a subscription belongs to the "attached" list, not this one.
select
  t.id            as "id",
  t.date          as "date",
  t.amount        as "amount",
  t.currency      as "currency",
  t.description   as "description",
  t.counterparty  as "counterparty"
from transactions t
where t.user_id = @userId
  and t.subscription_id is null
  and t.amount < 0
  and not exists (
    select 1 from transaction_allocations a
     where a.transaction_id = t.id and a.user_id = t.user_id
       and a.claimed_by_kind is not null
  )
  /* THE KEYSET FORM (khipu-private#253): strictly after (date, id) in the list's own order, so a
     client walking the picker while a sync inserts rows neither repeats nor skips
     one. `date` is NOT NULL, so no coalesce is needed (cf. transaction-page.sql). */
  and (@afterDate is null
       or t.date < @afterDate
       or (t.date = @afterDate and t.id < @afterId))
order by t.date desc, t.id desc
limit @limit
