-- The Needs review queue, grouped by merchant. Postgres.
--
-- The SQLite copy carries every argument. Here `$1` is the user and `$2` the
-- limit; `::int` is on the two counts because `count(*)` is `bigint` and `pg`
-- returns that as a string; `is_internal = false` because the column is a real
-- `boolean` (`= 0` is `operator does not exist: boolean = integer`).
with q as (
  select
    t.id, t.date, t.amount, t.currency,
    lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) as merchant_key,
    trim(coalesce(nullif(trim(t.counterparty), ''), t.description)) as merchant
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
)
select
  merchant_key as "merchantKey",
  min(merchant) as "merchant",
  currency as "currency",
  count(*)::int as "count",
  min(date) as "first",
  max(date) as "last",
  sum(amount) as "total",
  (count(*) over ())::int as "groupCount"
from q
group by merchant_key, currency
order by count(*) desc, merchant_key, currency
limit $2
