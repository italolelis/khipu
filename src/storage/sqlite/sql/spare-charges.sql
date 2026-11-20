-- Outflows no part of the app has claimed, with the parent's currency. SQLite.
--
-- ONE DEFINITION OF "MONEY THAT IS STILL SPARE", AND THERE USED TO BE TWO. The
-- instalment-series detector and the instalment payment matcher both need it,
-- and the two hand-written copies in `src/lib/property/index.ts` had already
-- drifted over whether a subscription counts. This file is what they became.
--
-- EVERY CLAUSE EARNS ITS PLACE:
--
--   claimed_by_kind is null       — already claimed is spoken for, whatever did
--                                   the claiming. A property today, and the same
--                                   answer for whatever claims next.
--   subscription_id is null       — a subscription has been claimed by the
--                                   subscription list. WITHOUT THIS the property
--                                   page offered twenty-two "instalment plans"
--                                   on the real database.
--   transfer_peer_account_id null — money moved between the reader's own
--                                   accounts is not spending.
--   is_internal = 0               — nor is an internal move.
--   security_id is null           — a trade is the portfolio's.
--   amount < 0                    — an inflow is not an instalment.
--
-- THE JOIN IS FOR THE CURRENCY AND THE SUBSCRIPTION, AND IT IS USER-SCOPED. The
-- view carries a currency column of its own, and the subscription is only on the
-- parent — so the join has to be here anyway, and the currency is taken from the
-- same row for consistency with what the old query did. The detector keys a
-- series on it, so two series in different currencies to the same payee stay
-- apart. `p.user_id = t.user_id` is on the join and not only in the WHERE
-- clause: a join condition is the one place a scoped query leaks while the WHERE
-- clause still looks right.
--
-- `id` IS THE TRANSACTION'S, NOT THE ALLOCATION'S, and both callers group by it
-- before doing anything. A rhythm is a property of the payment that left the
-- account: splitting one instalment into two halves for bookkeeping does not
-- make it two instalments, and feeding both to the detector would invent a
-- fortnightly cycle out of a monthly one. Contrast
-- `./unclaimed-allocations.sql`, which is per allocation because a cost IS a
-- part of an invoice.
--
-- `limit coalesce(@limit, -1)` IS HOW "NO CAP" IS SPELLED HERE. The series
-- detector caps itself at four thousand; the payment matcher has never had a cap
-- and must not silently acquire one, because a charge it cannot see is an
-- instalment reported as unlinked — and an instalment marked paid with no link
-- leaves that money counted twice, once as the plan and once as the month's run
-- rate. `limit null` is a `SQLITE_MISMATCH` datatype error rather than "no
-- limit", which is why this is a coalesce to a negative bound; the Postgres copy
-- takes `limit null` literally and needs neither.
select
  t.transaction_id as "id",
  t.date           as "date",
  t.amount         as "amount",
  p.currency       as "currency",
  t.description    as "description",
  t.counterparty   as "counterparty",
  t.category_id    as "categoryId",
  t.account_id     as "accountId"
from transaction_allocations t
join transactions p on p.id = t.transaction_id and p.user_id = t.user_id
where t.user_id = @userId
  and t.claimed_by_kind is null
  and p.subscription_id is null
  and t.transfer_peer_account_id is null
  and t.is_internal = 0
  and t.security_id is null
  and t.amount < 0
-- Fully ordered, because the LIMIT makes the tie-break decide which rows come
-- back. See `./unclaimed-allocations.sql` for why the null allocation id is
-- coalesced rather than ordered bare.
order by t.date desc, t.transaction_id desc, coalesce(t.allocation_id, -1) desc
limit coalesce(@limit, -1)
