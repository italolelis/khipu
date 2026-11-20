-- Inflows nothing has claimed, newest first, for the equity link picker. SQLite.
--
-- UNCLAIMED ONLY, so the picker cannot offer a deposit another payout or a
-- property has already taken. This is the same rule the subscription picker
-- keeps and for the same reason: refusing a choice on save while offering it two
-- clicks earlier is a form that wastes the reader's time to enforce a rule it
-- knew about. The claim is READ from the allocations view rather than re-derived
-- — `src/db/allocations.ts` argues at length that a rule spliced into three
-- places is a rule that gets spliced into two of them next time.
--
-- ON THE KIND AND NOT ON A PARTICULAR CLAIMER. `claimed_by_kind is null` means
-- nothing has taken this allocation, whatever the something is; naming `grant`
-- here would offer a deposit a Property had already accounted for, which is the
-- double count the claim exists to prevent.
--
-- INFLOWS ONLY, AND INTERNAL TRANSFERS EXCLUDED. A payout is money arriving from
-- OUTSIDE; a transfer between the reader's own accounts moved nothing.
-- `transfer_peer_account_id is null` is the stronger of the two tests and both
-- are kept: `is_internal` is what a rule set, and the peer id is what the
-- transfer matcher corroborated from evidence on both sides of the pair.
--
-- THE CURRENCY COMES FROM THE PARENT TRANSACTION. The view projects `t.currency`
-- onto every part, so the value is the same either way — it is joined because the
-- picker has to say which money it is offering, and a reader of this file should
-- be able to see that the answer came from the row that owns it.
--
-- CAPPED, AND THE CAP IS GENEROUS RATHER THAN INVISIBLE. A reader linking a
-- tender is looking for one deposit among the large ones, not scrolling a year.
-- 200 is not a page size and there is no pager behind it; a payout that predates
-- the two hundredth unclaimed inflow is recorded without a link, which the form
-- allows.
select
  a.transaction_id                              as "id",
  a.date                                        as "date",
  a.amount                                      as "amount",
  t.currency                                    as "currency",
  coalesce(a.description, a.counterparty, '')   as "description"
from transaction_allocations a
join transactions t on t.id = a.transaction_id and t.user_id = a.user_id
where a.user_id = @userId
  and a.claimed_by_kind is null
  and a.is_internal = 0
  and a.transfer_peer_account_id is null
  and a.amount > 0
/* `a.transaction_id` BREAKS THE TIE ON `a.date`, WHICH IS A DAY. The statement
   this replaces ordered on the date alone, so two deposits on one day came back
   in whatever sequence each server produced — invisible on screen, and the one
   thing a parity suite comparing row for row cannot tolerate. */
order by a.date desc, a.transaction_id desc
limit 200
