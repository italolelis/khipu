-- Spending per month, per institution, per category, converted. Postgres.
--
-- The SQLite copy carries the shared argument and none of it is restated here:
-- why the allocations view rather than the transactions table, why two CTEs
-- rather than one flat select, why the base currency is bound rather than
-- inlined, why the unconvertible count exists, what each predicate in the WHERE
-- clause is defending against, and what the ORDER BY is for.
--
-- ---------------------------------------------------------------------------
-- SIX THINGS DIFFER, AND NOT ONE OF THEM IS COSMETIC. khipu-private#143 is the spike
-- because the reporting queries are where the dialects actually disagree, so
-- every item below was run against both servers rather than reasoned about.
-- `rollup-dialects.test.ts` keeps the row shapes that prove it.
--
-- ONE, `$1` AND `$2` FOR `@userId` AND `@base`. The placeholder syntax, which is
-- the whole reason ADR-0004 accepts two files per query. Postgres will repeat a
-- numbered placeholder, which is why `$2` simply appears three times below where
-- SQLite needs a named parameter to bind one value once.
--
-- TWO, `t.is_internal = false` AND NOT `= 0`. `is_internal` is `integer` on
-- SQLite and a real `boolean` here — the third of the four kinds of difference
-- `schema.pg.ts` permits and `schema-parity.ts` checks for. `= 0` is not a
-- slightly wrong answer here, it is a hard error: `operator does not exist:
-- boolean = integer`. SQLite does accept `= false`, so one spelling for both
-- files was available and was rejected: each file should read as the dialect it
-- is, and a reader checking this one against `\d transactions` should see the
-- type the column has.
--
-- THREE, `::int` ON THE UNCONVERTIBLE COUNT. It is `sum(case … then 1 else 0
-- end)`, and `sum` over an integer is `bigint` here — which `pg` hands back to
-- JavaScript as a STRING, because a 64-bit integer does not fit a double.
-- Without the cast this adapter returns `{ unconverted: "1" }` where SQLite
-- returns `{ unconverted: 1 }`, which ADR-0004 calls the one thing a port exists
-- to prevent. `./counts.sql` carries the long version, including why the cast is
-- in the query rather than in a mapper. `sum(base_amount)` needs NO cast: `sum`
-- over `double precision` is `double precision`, and is `numeric` only for
-- `numeric` and integer inputs — which is precisely what ADR-0004's refusal to
-- make money `numeric` buys.
--
-- FOUR, THE GROUPING KEYS ARE CTE COLUMNS RATHER THAN SELECT ALIASES, WHICH
-- MATTERS MORE HERE THAN THERE. Postgres resolves a name in `GROUP BY` to an
-- INPUT column in preference to an output one, so the old shape's `GROUP BY …
-- bucket` binds `categories.bucket` and the statement then fails outright with
-- `column "peer.kind" must appear in the GROUP BY clause or be used in an
-- aggregate function`. That is the same permissiveness SQLite shows, reported as
-- an error rather than as a quietly merged group. And in `HAVING` Postgres
-- allows no output alias at all: `having amount > 0` is `column "amount" does
-- not exist` when nothing shadows the name, and binds the ungrouped source
-- column when something does. Naming real columns is what makes the question not
-- arise in either dialect.
--
-- FIVE, `order by … coalesce(category_id, '')`. NULLs sort LAST here and FIRST
-- on SQLite, so a bare `category_id` would be the one remaining difference in
-- the clause that exists to remove differences.
--
-- SIX, THE `allocation_rows` FENCE, WHICH THE SQLITE COPY DOES NOT HAVE AND MUST
-- NOT GROW. Postgres inlines a CTE and then re-read the allocations view once
-- per account; `materialized` is what stops it. SQLite has the opposite
-- problem and the opposite cure — `src/db/allocations.ts` records that it
-- treats the view as a co-routine and SKIPS the unreferenced claim column,
-- which is the whole reason the correlated form is fast there. A fence in the
-- SQLite copy would defeat that skipping. The long version is beside the CTE
-- itself, below.
--
-- ---------------------------------------------------------------------------
-- AND THREE THINGS THAT LOOKED LIKE DIFFERENCES AND ARE NOT, checked rather
-- than assumed, because assuming is how a transliteration happens. `substr(text,
-- int, int)` is standard and identical. `||` concatenates strings in both.
-- And a correlated scalar subquery with `order by … limit 1` inside a CTE, with
-- a bound parameter in its WHERE clause, plans and answers the same way — which
-- is the whole of the FX lookup.
with
/* ONE PASS OVER THE ALLOCATIONS VIEW, AND `MATERIALIZED` IS WHAT GUARANTEES IT.

   Postgres inlines a CTE by default, which left this query free to put
   `accounts` on the outer side of a nested loop and re-evaluate the ENTIRE view
   once per account. Measured on a copy of a real database with fifteen
   accounts:

     Append (actual time=4.3..35.3 rows=6781 loops=15)

   Fifteen passes over thirteen thousand transactions, each re-deriving every
   claim, for one aggregate. Forcing a single evaluation took the query from
   430 ms to 140 ms — and seven routes pay for this read, so it is the cheapest
   remaining win in the app.

   THE PREDICATES ARE REPEATED HERE, NOT MOVED. A materialized CTE is an
   optimisation fence: nothing from the outer query is pushed into it, so
   without these three the fence would materialise every allocation this user
   has and filter afterwards. They are a COPY of what the outer WHERE already
   says, deliberately — the outer clause stays exactly as it was so that the
   filtering remains stated where a reader looks for it, and so that deleting
   this block changes performance and never figures. The other two conditions
   (`bucket <> 'income'`, and the credit-card case) are NOT copied: they read
   columns from the joined `categories` and `accounts` rows, which this fence
   does not have.

   IT CHANGES THE SUMS IN THE LAST BITS, and that is worth knowing rather than
   discovering. A different join order sums the same `double precision` values
   in a different sequence, and floating-point addition is not associative.
   Measured across all 1027 output rows: 122 differ, the largest by 4.5e-13,
   none by more than 0.005, and the `unconverted` counts are identical. That is
   below any rounding the app displays and is the same variation Postgres can
   already produce by changing its own plan. `monthly-spend-plan.test.ts` is the
   guard that this fence stays in place.

   `select *` RATHER THAN THE SIX COLUMNS THE OUTER QUERY READS, and the
   alternative was tried in the head rather than in the file: naming them
   narrows what is materialised by `description`, `counterparty` and
   `claimed_by_id`, which nothing downstream touches. It is not taken because
   the fence would then have to be edited every time the projection above it
   changes, and a fence that drifts out of step with its caller fails by
   returning a column that is not there — a build-time error at best and a
   silently missing field at worst. The view is thirteen narrow columns; the
   cost of carrying three unused ones through one pass is not measurable
   against the fifteen passes this removes. */
/* THE SPLITS THESE TWO READS TAKE BY THEIR PARTS. A split is checked when it is saved, but the importer can change
   the parent afterwards (a corrected amount, or a credit that turns out to be a debit) and leave the parts as they
   were. Parts that no longer add up to the parent are stale, and the row is then read as the parent, as in the
   income reads. ADDING UP IS THE WRITER'S TEST (`src/db/allocations.ts`), DIGIT FOR DIGIT: `Math.round(amount *
   100)` on each part, which is `floor(x * 100 + 0.5)`. SQL `round` is not: it takes a negative tie away from zero,
   and Postgres takes a double's tie to even, so a split the writer accepted read as stale.

   ONE EXCEPTION: a stale payment split into payments, with a property cost on one of its PARTS, keeps its parts.
   Property still shows that cost against the part, so reading the corrected parent would count the money in both
   places. The parts are read as they are, and the amount the correction added or removed is left unallocated.
   The cost is matched through the part it names, because it need not name the transaction. */
kept_splits as (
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
),
allocation_rows as materialized (
  select al.*, tx.movement, tx.quantity
    from transaction_allocations al
    -- `movement` and `quantity` are not on the allocations view; joined back from the transaction each part belongs to.
    join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
   where al.user_id = $1
     and al.is_internal = false
     and al.claimed_by_kind is null
     and (al.is_split = 0 or al.transaction_id in (select transaction_id from kept_splits))
   union all
    /* A SPLIT THAT `kept_splits` LEAVES OUT IS ITS PARENT: the row as it is now, unsplit.
       Its parts are stale and are left out above. A CLAIM ON THE WHOLE TRANSACTION STILL HOLDS: the four lookups
       below are the view's own unsplit match (`src/db/allocations.ts`), so a claimed parent is not selected at all.
       A cost bound to one part of a RECEIPT, or of a split whose sign the bank reversed, claims nothing here, as on an
       unsplit row. */
    select tx.id, null::integer, tx.user_id, tx.account_id, tx.date, tx.amount, tx.currency, tx.category_id,
           tx.is_internal, tx.transfer_peer_account_id, tx.description, tx.counterparty, tx.security_id, 0,
           null::text, null::integer, tx.movement, tx.quantity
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
),
allocated as (
  select
    substr(t.date, 1, 7)             as month,
    coalesce(a.institution, 'other') as institution,
    /* A TRANSFER INTO A BROKER OR A PENSION IS SAVING, and the destination
       account is the evidence — no rule required, and no category the reader
       has to remember to create. Their own category still wins where they set
       one. */
    case
      when c.name is not null then c.name
      when peer.kind in ('brokerage', 'pension') then 'Into ' || peer.name
      else 'Uncategorised'
    end                              as category,
    c.id                             as category_id,
    case
      when c.bucket is not null then c.bucket
      when peer.kind in ('brokerage', 'pension') then 'invest'
      else 'variable'
    end                              as bucket,
    t.amount                         as raw_amount,
    -t.amount                        as spent,
    /* THE ALIAS TABLE, RENDERED — the third place it is written down. See the
       SQLite copy, and `rollup-dialects.test.ts` for what stops the three
       drifting apart. */
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.date                           as on_date,
    /* A SHARE TRADE IS NOT SPENDING AND IS NOT SAVING UNTIL IT IS NETTED. It is
       flagged here and folded below (`trade_days`), because the rows have to be
       converted at their own dates first, like every other amount. */
    case when t.movement = 'trade' then 1 else 0 end as is_trade
  from allocation_rows t
  -- Every join is user-scoped, not just the WHERE clause. See the SQLite copy.
  join accounts a         on a.id = t.account_id                  and a.user_id = t.user_id
  left join categories c  on c.id = t.category_id                 and c.user_id = t.user_id
  left join accounts peer on peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
 where t.user_id = $1
   and t.date <= $4
   and t.is_internal = false
   /* A CLAIMED ALLOCATION IS NOT SPENDING. Something else in the app has taken
      it as its own: a property bought an asset rather than consuming the money,
      and a transfer duty averaged into a typical month reported a five-figure
      month nobody had. ON THE KIND, NOT ON A PARTICULAR ONE — whatever claims
      an allocation next already accounts for that euro somewhere, so it belongs
      out of the run rate on the same terms rather than by a second predicate
      here. The claim is derived in the view, so deleting the cost releases it. */
   and t.claimed_by_kind is null
   and (
     /* A SHARE TRADE, WHATEVER ITS SIGN OR ITS CATEGORY. A buy is money out and a
        sell is money in, and neither is read on its own: `trade_days` below
        folds a day's trades into ONE figure, buys minus sells, and the rollup nets
        them across the switch window. Without this a
        sell never reached here (it is money in) and a buy counted whole, so a
        month that sold one fund to buy another read as saving the full purchase
        price — a savings rate made of reinvestment. */
     t.movement = 'trade'
     or (
       /* AN INCOME-BUCKET CATEGORY IS NOT SPENDING. Without this a salary filed
          under "Salary" appears as a spending line of −13,627, and the bucket
          totals are handed a key they have none for. */
       coalesce(c.bucket, '') <> 'income'
       /* Money out everywhere, PLUS every non-internal movement on a credit card. A
          positive on a card is a refund, never earnings, so it belongs here
          reducing the category it originally inflated. */
       /* A CREDIT FILED UNDER A SPENDING CATEGORY IS A REFUND, on a bank account as on a
          card: it reduces the Category it came out of rather than vanishing from here
          and clearing the income floor (`./monthly-income.sql` leaves it out). It needs
          a Category, because an unfiled credit is still judged by that floor, and it
          cannot be a share row: a sale is the depot changing shape and is folded as a
          trade or left out. A month where refunds exceed the Category's spending drops
          the Category, as a card's already does (the rollup keeps positive totals).
          The Category's bucket is already known not to be income, so a credit under an
          invest Category nets against saving in the same month. */
       and (t.amount < 0 or a.kind = 'credit'
            or (c.id is not null and t.movement is null and t.quantity is null))
       /* A BROKER'S OWN DEPOSIT OR WITHDRAWAL IS NOT SPENDING. It is the owner moving
          own money between a bank and a broker, and a Withdrawal with no bank leg
          imported would otherwise sit here as an uncategorised outflow. Matched on the
          account's institution (bound as an array — see `./monthly-income.sql`, which
          leaves the same rows out of income) and the line's own words. */
       and not (
         coalesce(a.institution, '') = any($3)
         and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')
       )
       -- A DIVIDEND, ITS REVERSAL AND ITS WITHHOLDING TAX ARE INCOME, NOT SPENDING. They are netted per
       -- payer-day in `./monthly-income.sql`; a reversal or a tax line is negative, so it would
       -- otherwise be filed here as an outflow AND be counted in income — twice.
       -- The predicate is held identical across files by `dividend-predicate.test.ts`.
       and not (
         lower(t.description) like 'dividend%'
         and lower(t.description) not like 'dividend tax%'
         and lower(t.description) not like 'dividend reinvest%'
         and t.movement is null
       )
       and not (lower(t.description) like 'dividend tax%' and t.movement is null)
     )
   )
),
converted as (
  select
    allocated.*,
    case
      when allocated.quote = $2 then allocated.spent
      else allocated.spent
           / (case when allocated.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = allocated.quote
                   and fx.date <= allocated.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when $2 = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = $2
                   and fx.date <= allocated.on_date
                 order by fx.date desc
                 limit 1
             ) end)
    end as base_amount
  from allocated
),
spend_lines as (
  select
    month,
    institution,
    category,
    category_id,
    bucket,
    /* NULL WHEN EVERY ROW IN THE GROUP WAS UNCONVERTIBLE, which the caller must
       SKIP rather than coalesce. Zero would put a category on the chart with no
       figure in it, and arithmetic on a null makes the whole month NaN. */
    sum(base_amount) as amount,
    /* HOW MANY ROWS THIS GROUP IS SHORT BY. `sum` skips NULL, so a currency with
       no published rate on the day leaves a total as silently as an unconverted
       one used to join it wrong — same failure, opposite direction, and the second
       is only better because it is smaller. */
    sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)::int
      as unconverted,
    /* OF THOSE, HOW MANY WERE MONEY OUT. A refund no rate converts is short too, and `unconverted` says so,
       but it is not proof that the source's month was imported: only a debit is. The rollup reads this. */
    sum(case when raw_amount < 0 and base_amount is null then 1 else 0 end)::int
      as unconverted_debits,
    /* HOW MANY ROWS WERE MONEY IN, converted or not. The rollup says a month's refunds cover its spending
       only when one exists: a group that nets to nothing because its only row is a zero has none. */
    sum(case when raw_amount > 0 then 1 else 0 end)::int
      as refunds,
    null::text as day,
    0 as net_sales
  from converted
  where is_trade = 0
  group by month, institution, category, category_id, bucket
  /* NO `HAVING`: EVERY GROUP THAT HAS A ROW IS RETURNED, WHATEVER IT NETS TO. A negative total
     is what lets a refund at one institution net a charge at another; a zero or negative one
     is how the rollup knows a month whose refunds cover its spending still happened; and a
     NULL one (every row unconvertible) is what makes the loss countable, since a month that
     is simply absent looks like one in which nothing happened. The rollup (`src/db/rollup.ts`)
     sums a Category over the institutions that feed the month, lists it only if the COMBINED
     figure is positive (the order Budget uses), and reads only a positive group, or one holding
     a DEBIT no rate converts (`unconvertedDebits`), as proof that a source's month was imported:
     an unconverted REFUND is counted in `unconverted`, to disclose it, and proves nothing. `refunds`
     says a group holds a credit at all, so a lone zero is not mistaken for a refund. */
),
/* TRADES ARE KEPT PER DAY, NOT PER MONTH, AND PER INSTITUTION UNTIL COVERAGE IS
   APPLIED. A sale's proceeds offset buying only within `SWITCH_WINDOW_DAYS` of the
   sale (ADR-0028), which is a distance between two DATES: a month total cannot say
   whether a sale on the 28th and a buy on the 3rd are six days apart or whether a
   sale on the 1st and a buy on the 30th are twenty-nine. The window itself is
   applied in `src/db/rollup.ts` (`lib/net-sales.ts`), which a recursive CTE here
   would only have written twice and an expiring carry does not fit a clamped
   running sum. `month` stays, derived from the day, so the grouping the rollup
   applies coverage on is unchanged. */
trade_days as (
  select on_date as day, institution, coalesce(sum(base_amount), 0) as s,
    sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)::int as unconverted
  from converted
  where is_trade = 1
  group by on_date, institution
)
select
  month,
  institution,
  category,
  category_id as "categoryId",
  bucket,
  amount as "amount",
  unconverted as "unconverted",
  unconverted_debits as "unconvertedDebits",
  refunds as "refunds",
  day as "day",
  net_sales as "netSales"
from (
  select month, institution, category, category_id, bucket, amount, unconverted, unconverted_debits, refunds, day, net_sales
    from spend_lines
  union all
  select
    substr(day, 1, 7) as month,
    institution,
    'Investments, net of sales' as category,
    null::text as category_id,
    'invest' as bucket,
    s as amount,
    unconverted,
    0 as unconverted_debits,
    0 as refunds,
    day,
    0 as net_sales
    from trade_days
) combined
/* ORDERED SO THE TWO ADAPTERS RETURN THE SAME ROWS IN THE SAME SEQUENCE. The
   caller sorts lines by amount, so this buys nothing on screen; it buys a parity
   suite that can compare row for row, and a diff that reads. `coalesce` rather
   than a bare `category_id` because NULLs sort FIRST here and LAST on Postgres,
   which would be a difference in the one thing this clause exists to remove. */
order by month, institution, category, coalesce(category_id, ''), coalesce(day, '')
