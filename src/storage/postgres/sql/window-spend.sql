-- Every spending line in a window, one row per allocation, unconverted. Postgres.
--
-- The SQLite copy carries the argument. The differences are the placeholders,
-- `is_internal` (a real boolean here: `= 0` is a hard error) and the brokers,
-- bound as an array and matched with `any` rather than `json_each`.
--
-- WHAT THE WRAPPED MERCHANT CARD GROUPS (#155). A merchant is decided in
-- TypeScript, by `merchantKey` in `src/lib/subscriptions/normalise.ts`, which no
-- SQL expression can reproduce; so this read hands back the lines and the text
-- they were printed with, and the grouping happens where the normaliser lives.
--
-- THE SAME LINES `./monthly-spend.sql` CALLS SPENDING, IN THE TWO SPEND BUCKETS.
-- Its predicate is copied, not paraphrased: the allocations view (so a split's
-- invested part is not a merchant's spend), no internal rows, no claimed
-- allocations, no income-bucket categories, money out or any credit-card
-- movement, plus a credit filed under a spending Category (either is a refund, and
-- reduces what was spent there), no broker deposits or
-- withdrawals, no dividend-typed rows. Share trades are left out entirely: they
-- are the invest Bucket, and so is anything an investing Category or a broker
-- peer makes `invest`. What remains is fixed and variable spending, which is the
-- "spent" the money card shows. A copy that drifted from the cashflow one would
-- name a "place you spent the most" out of rows Cashflow does not call spending.
--
-- NOT CONVERTED HERE. The caller converts each line at its own date with
-- `convert` (`src/lib/money/currency.ts`), the canonical rendering of the rule,
-- and counts the lines that had no rate. A fourth SQL rendering of the FX lookup
-- would be one more copy for `rollup-dialects.test.ts` to hold together.
--
-- `spent` IS POSITIVE FOR MONEY OUT, negated once here as the cashflow query does.
with kept_splits as (
  select sp.transaction_id
    from transaction_splits sp
    join transactions tx on tx.id = sp.transaction_id and tx.user_id = sp.user_id
   where sp.user_id = $1
   group by sp.transaction_id, tx.amount
  having sum(floor(sp.amount * 100 + 0.5)) = floor(tx.amount * 100 + 0.5)
      or (tx.amount < 0 and max(sp.amount) < 0
          and exists (select 1 from transaction_splits claimed
                        join property_costs pc on pc.split_id = claimed.id and pc.user_id = claimed.user_id
                       where claimed.user_id = $1 and claimed.transaction_id = sp.transaction_id))
)
select
  t.date                           as "date",
  t.description                    as "description",
  t.counterparty                   as "counterparty",
  -t.amount                        as "spent",
  t.currency                       as "currency"
from (
  select al.transaction_id, al.user_id, al.account_id, al.date, al.amount, al.currency, al.category_id,
         al.is_internal, al.transfer_peer_account_id, al.description, al.counterparty, al.claimed_by_kind,
         tx.movement, tx.quantity
    from transaction_allocations al
    join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
   where al.is_split = 0 or al.transaction_id in (select transaction_id from kept_splits)
  union all
  /* A split whose parts no longer add up is its parent (see `./monthly-spend.sql`). */
  select tx.id, tx.user_id, tx.account_id, tx.date, tx.amount, tx.currency, tx.category_id,
         tx.is_internal, tx.transfer_peer_account_id, tx.description, tx.counterparty, null,
         tx.movement, tx.quantity
      from transactions tx
     where tx.user_id = $1
       and tx.id in (select sp.transaction_id from transaction_splits sp where sp.user_id = $1)
       and tx.id not in (select transaction_id from kept_splits)
       and not exists (select 1 from property_costs pc
                        where pc.user_id = tx.user_id and pc.transaction_id = tx.id and pc.split_id is null)
       and not exists (select 1 from property_instalments pi
                        where pi.user_id = tx.user_id and pi.transaction_id = tx.id)
       and not exists (select 1 from loan_events le
                         join loans l on l.id = le.loan_id and l.user_id = le.user_id
                        where le.user_id = tx.user_id and le.transaction_id = tx.id and l.property_id is not null)
       and not exists (select 1 from liquidations lq
                        where lq.user_id = tx.user_id and lq.transaction_id = tx.id)
) t
/* EVERY JOIN IS USER-SCOPED, NOT JUST THE WHERE CLAUSE (see `./monthly-spend.sql`). */
join accounts a         on a.id = t.account_id                  and a.user_id = t.user_id
left join categories c  on c.id = t.category_id                 and c.user_id = t.user_id
left join accounts peer on peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
where t.user_id = $1
  and t.date >= $3
  and t.date <= $4
  and t.is_internal = false
  and t.claimed_by_kind is null
  and coalesce(t.movement, '') <> 'trade'
  /* The Bucket, as `./monthly-spend.sql` derives it: the Category's, else `invest`
     for a transfer into a broker or a pension, else `variable`. */
  and (case
         when c.bucket is not null then c.bucket
         when peer.kind in ('brokerage', 'pension') then 'invest'
         else 'variable'
       end) in ('fixed', 'variable')
  /* A credit filed under a spending Category is a refund, on a bank account as on a card. */
  and (t.amount < 0 or a.kind = 'credit'
       or (c.id is not null and t.movement is null and t.quantity is null))
  and not (
    coalesce(a.institution, '') = any($2)
    and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')
  )
  -- The predicate is held identical across files by `dividend-predicate.test.ts`.
  and not (
    lower(t.description) like 'dividend%'
    and lower(t.description) not like 'dividend tax%'
    and lower(t.description) not like 'dividend reinvest%'
    and t.movement is null
  )
  and not (lower(t.description) like 'dividend tax%' and t.movement is null)
/* ORDERED SO THE TWO ADAPTERS RETURN THE SAME ROWS IN THE SAME SEQUENCE. */
order by t.date, t.transaction_id, t.amount
