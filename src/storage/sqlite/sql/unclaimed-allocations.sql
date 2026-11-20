-- Allocations nothing has claimed, newest first, capped. SQLite.
--
-- WHAT THIS FEEDS: the cost proposals on a property page. A jurisdiction pack
-- matches a statutory name — Grunderwerbsteuer, ITBI — against the description
-- of a charge the reader has already paid, and offers it as a cost of buying.
-- Nothing is written until they accept, which is why this is a read.
--
-- PER ALLOCATION AND NOT PER TRANSACTION, which is the difference from
-- `./spare-charges.sql` that matters most. A cost IS a part of an invoice: one
-- German notary bill carries the purchase deed and the lender's charge, one
-- payment with two opposite purposes, and the reader has to be able to accept
-- one half as an acquisition cost and leave the other in ordinary spending.
-- `allocation_id` is null for a transaction that was never split, which is the
-- view's own way of saying "the whole of it".
--
-- UNCLAIMED BY ANYTHING, NOT MERELY BY A PROPERTY. `src/db/allocations.ts`:
-- "'Has anything claimed this?' is `claimed_by_kind IS NULL`, and it is what
-- every spending consumer wants… asking for `= 'property'` there would quietly
-- let the next kind be counted twice." A charge an equity payout has taken is
-- not spare money to offer as a transfer duty.
--
-- AND IT DOES *NOT* EXCLUDE SUBSCRIPTIONS, which `./spare-charges.sql` does.
-- That asymmetry is deliberate and the two files are the place to state it: a
-- cost is recognised by a statutory NAME, so a recurring charge that carries one
-- is still a cost of buying. A rhythm is recognised by its shape alone, so a
-- subscription offered as an instalment plan is a false positive — and was,
-- twenty-two times on the real database, until that file's clause was added.
--
-- `amount < 0` IS BELT AND BRACES AND STAYS. `detectCosts` refuses an inflow
-- too, so removing this changes no answer — it stays because reading half the
-- table in order to discard it in TypeScript is the wrong shape, not because a
-- test defends it.
--
-- THE LIMIT IS A CAP AND THE READER IS NOT TOLD WHEN IT BITES. Two thousand
-- unclaimed outflows is far more than any pack will match, but if that ever
-- stops being true this silently stops proposing the oldest charges. Bound
-- rather than written out, so the number sits at the call site with its reason.
select
  transaction_id as "transactionId",
  allocation_id  as "splitId",
  date           as "date",
  amount         as "amount",
  description    as "description",
  counterparty   as "counterparty"
from transaction_allocations
where user_id = @userId
  and claimed_by_kind is null
  and transfer_peer_account_id is null
  and is_internal = 0
  and security_id is null
  and amount < 0
/* FULLY ORDERED, WHICH `date desc` ALONE IS NOT — and here that decides WHICH
   ROWS come back rather than only their sequence, because of the LIMIT below.
   A day holds many charges, so a bare `date desc` leaves the cut at two
   thousand to whatever order the view happened to produce, and the two adapters
   would propose different charges from the same data.
   `coalesce(allocation_id, -1)` rather than a bare column because NULLs sort
   FIRST here and LAST on Postgres, which would be a difference in the clause
   that exists to remove differences. Ids are positive, so the substitute puts a
   whole-transaction row after the split rows of the same payment in both. */
order by date desc, transaction_id desc, coalesce(allocation_id, -1) desc
limit @limit
