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
-- movement (a refund reduces what was spent there), no broker deposits or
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
select
  t.date                           as "date",
  t.description                    as "description",
  t.counterparty                   as "counterparty",
  -t.amount                        as "spent",
  t.currency                       as "currency",
  /* The four columns `./monthly-spend.sql` groups a line by, derived as it
     derives them, so the daily series (#223) can net and key rows as the month does. */
  coalesce(a.institution, 'other') as "institution",
  c.id                             as "categoryId",
  case
    when c.name is not null then c.name
    when peer.kind in ('brokerage', 'pension') then 'Into ' || peer.name
    else 'Uncategorised'
  end                              as "category",
  case
    when c.bucket is not null then c.bucket
    when peer.kind in ('brokerage', 'pension') then 'invest'
    else 'variable'
  end                              as "bucket"
from (
  select al.*, tx.movement
    from transaction_allocations al
    join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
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
  and (t.amount < 0 or a.kind = 'credit')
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
