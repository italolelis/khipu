-- The Needs review queue, grouped by merchant. SQLite.
--
-- THE QUEUE IS THE `uncategorised` TAB'S SET, PREDICATE FOR PREDICATE
-- (`./transaction-view-counts.sql`): uncategorised, not internal, not split, not
-- already filed as saving. A queue and a tab count that disagreed would send a
-- reader looking for rows that are not there; the row count shown on both is
-- that tab count itself, and this read only groups.
--
-- A MERCHANT IS THE COUNTERPARTY, ELSE THE DESCRIPTION (the same choice
-- `createRuleFromTransaction` makes for a Rule's pattern), trimmed and lowered so
-- "Lidl" and " LIDL " are one group. `lower()` here is ASCII-only on SQLite and
-- Unicode on Postgres, so a merchant that differs only by a non-ASCII capital
-- can group differently across the two; the ids read beside this uses the same
-- expression per dialect, so a settle always files what the screen showed.
--
-- ONE GROUP PER (merchant, currency): summing a EUR and a USD charge into one
-- total is a number that means nothing and looks fine.
--
-- THE DERIVED COLUMNS ARE PROJECTED IN A CTE AND GROUPED BY THEIR NAMES, because
-- `GROUP BY` prefers an input column to an output alias (AGENTS.md § Persistence;
-- `./monthly-spend.sql` is the pattern).
--
-- `count(*) over ()` IS THE NUMBER OF GROUPS BEFORE `limit`, so the screen can say
-- "showing 50 of 212 merchants" without a second statement. The order is total
-- (count, then key, then currency) so the next group in the "up next" flow does
-- not shuffle between reads.
with q as (
  select
    t.id, t.date, t.amount, t.currency,
    lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description))) as merchant_key,
    trim(coalesce(nullif(trim(t.counterparty), ''), t.description)) as merchant
  from transactions t
  where t.user_id = @userId
    and t.category_id is null
    and t.is_internal = 0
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
  count(*) as "count",
  min(date) as "first",
  max(date) as "last",
  sum(amount) as "total",
  count(*) over () as "groupCount"
from q
group by merchant_key, currency
order by count(*) desc, merchant_key, currency
limit @limit
