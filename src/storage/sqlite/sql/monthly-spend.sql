-- Spending per month, per institution, per category, converted. SQLite.
--
-- THE HARDEST QUERY IN THE REPOSITORY, AND THE ONE khipu-private#143 EXISTS TO PROVE. Six
-- tables, FX conversion at each row's own date, split allocation, the claim, and
-- both recorded dialect divergences land in it. Read the Postgres copy beside
-- this one: it is not a transliteration, and the differences are argued there
-- rather than assumed to be cosmetic.
--
-- ---------------------------------------------------------------------------
-- IT READS THE ALLOCATIONS VIEW, NOT THE TRANSACTIONS TABLE.
--
-- A split payment contributes one row per part, so €400 lands in one category
-- and €1,000 in another. Reading `transactions` would put the whole €1,400
-- under a single category and nothing would look wrong. `src/db/allocations.ts`
-- argues the case: the failure mode a splits table introduces is not storage,
-- it is the six places that already group by `category_id` and quietly report
-- the parent's single category.
--
-- ---------------------------------------------------------------------------
-- WHY THERE ARE TWO CTEs AND NOT ONE FLAT SELECT.
--
-- The previous version of this query was a TypeScript template literal with the
-- conversion expression interpolated into the SELECT list and TWICE into the
-- HAVING clause. A `.sql` file cannot be interpolated into, so the derived
-- columns are projected once in `allocated`, converted once in `converted`, and
-- aggregated by NAME in the outer query.
--
-- WHICH IS ALSO WHAT REMOVES BOTH DIALECT DIVERGENCES RATHER THAN WORKING
-- AROUND THEM, and that is the part worth copying into the five batches that
-- follow. `month`, `institution`, `category` and `bucket` are real columns of
-- `converted`, so `GROUP BY bucket` cannot resolve to `categories.bucket`
-- behind the reader's back and `HAVING` has no alias left to mis-resolve. Both
-- rules were re-derived against both servers rather than reasoned about, and
-- `rollup-dialects.test.ts` keeps the row shapes that prove it:
--
--   * SQLite resolves a bare name in `HAVING` to the SOURCE column in
--     preference to the SELECT alias — the divergence AGENTS.md records. The
--     old query worked around it by repeating the whole conversion expression.
--   * SQLite ALSO prefers an input column in `GROUP BY`. `GROUP BY bucket` over
--     a `bucket` alias binds `categories.bucket`, which collapses an `invest`
--     group into a `variable` one and then labels the total from an arbitrary
--     row. It was masked in production only because the `category` key happens
--     to separate the same rows.
--   * Postgres agrees about `GROUP BY` and then REFUSES the query, because the
--     expression references an ungrouped `peer.kind`. In `HAVING` it refuses an
--     output alias outright.
--
-- MEASURED, BECAUSE A CTE IS NOT FREE AND THIS FILE IS ON EVERY DASHBOARD.
-- Against a copy of a large database (10,000 transactions, 1,000 groups) the
-- interpolated version ran in a median 70.9 ms over twenty runs and this one in
-- 72.2 ms — 1.8%, inside the run-to-run spread — and the two return identical
-- rows, group for group and figure for figure. `allocations.ts` says in
-- capitals to re-measure rather than assume a rewrite or an index helps; this
-- is that measurement.
--
-- ---------------------------------------------------------------------------
-- THE CONVERSION IS A THIRD RENDERING OF ONE RULE, AND THAT IS A REAL COST.
--
-- `convert` in `src/lib/money/currency.ts` is the JavaScript one, `toBaseSql`
-- there is the generated-SQL one, and this is the file one. The first two have
-- `fx-sql.test.ts` holding them together; `rollup-dialects.test.ts` is what holds
-- this one to them, and it compares FIGURES rather than text, because the three
-- renderings are not meant to be textually alike.
--
-- THE BASE CURRENCY IS BOUND HERE AND WAS INLINED BEFORE. `toBaseSql` inlines
-- it — and therefore validates it against ISO 4217, since it comes off a
-- profile a reader can type into — because better-sqlite3 will not mix named
-- parameters with the positional ones its callers already used. This file is
-- named parameters throughout, so there is nothing to mix and the base is
-- simply bound. It is still worth validating upstream, and `src/db/rollup.ts`
-- does: a code no rate is quoted against converts every row to nothing, which
-- is a silent hole rather than an error.
--
-- THE `1.0` IN EACH RATE EXPRESSION IS WHAT MAKES THE PIVOT FREE. Frankfurter
-- quotes units per euro, so EUR has no row in `fx_rates` and never will; the
-- `when … = 'EUR' then 1.0` branch is how a euro amount, or a euro base, skips
-- the table entirely. `toBaseSql` drops the second factor altogether when the
-- base is the pivot, which it can do because it is generated per call and this
-- is not — multiplying by a literal 1.0 is the same arithmetic.
--
-- AND THE SHORT-CIRCUIT ON THE FIRST BRANCH IS MEASURED, NOT TIDY. 12,400 of
-- 12,700 allocations are already in the base currency, and without it every one
-- of them pays for a correlated lookup to be told its rate is 1.
with /* THE SPLITS THESE TWO READS TAKE BY THEIR PARTS. A split is checked when it is saved, but the importer can change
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
   where sp.user_id = @userId
   group by sp.transaction_id, tx.amount
  having sum(floor(sp.amount * 100 + 0.5)) = floor(tx.amount * 100 + 0.5)
      or (tx.amount < 0 and max(sp.amount) < 0
          and exists (select 1 from transaction_splits claimed
                        join property_costs pc on pc.split_id = claimed.id and pc.user_id = claimed.user_id
                       where claimed.user_id = @userId and claimed.transaction_id = sp.transaction_id))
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
    /* CARRIED THROUGH SO THE UNCONVERTIBLE COUNT CAN TELL A MISSING RATE FROM A
       MISSING AMOUNT. `unconvertibleSql` guards on `amount IS NOT NULL` for the
       same reason. Both amount columns the view reads are NOT NULL today, which
       is exactly the kind of fact that stops being true quietly. */
    t.amount                         as raw_amount,
    /* NEGATED HERE, ONCE. Spending is money out, so a line of 2,000 is 2,000
       spent; the sign flip belongs with the projection rather than inside the
       conversion, where the old shape repeated it three times. */
    -t.amount                        as spent,
    /* THE ALIAS TABLE, RENDERED. GBp and GBX are London quoting pence and
       normalising is exact; USDT and USDC stand in for USD, which `currency.ts`
       argues at length is a stated simplification rather than a free one. This
       is the third place that table is written down, and `rollup-dialects.test.ts`
       is what stops the three drifting. */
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
  /* `movement` AND `quantity` ARE NOT ON THE ALLOCATIONS VIEW, so they are joined back from the
     transaction each part belongs to — one primary-key lookup per allocation, the
     transaction the view itself is built from. Adding it to the view instead would
     be a migration of both dialects' view bodies for one predicate. */
  from (
    /* NAMED, AND `claimed_by_id` LEFT OUT, because the union below keeps SQLite from flattening this and it would
       then look up the claim's id on every allocation for a column nothing here reads. Measured: the read took half
       again as long with `al.*`. */
    select al.transaction_id, al.allocation_id, al.user_id, al.account_id, al.date, al.amount, al.currency,
           al.category_id, al.is_internal, al.transfer_peer_account_id, al.description, al.counterparty,
           al.security_id, al.is_split, al.claimed_by_kind, null as claimed_by_id, tx.movement, tx.quantity
      from transaction_allocations al
      join transactions tx on tx.id = al.transaction_id and tx.user_id = al.user_id
     where al.is_split = 0 or al.transaction_id in (select transaction_id from kept_splits)
    union all
    /* A SPLIT THAT `kept_splits` LEAVES OUT IS ITS PARENT: the row as it is now, unsplit.
       Its parts are stale and are left out above. A CLAIM ON THE WHOLE TRANSACTION STILL HOLDS: the four lookups
       below are the view's own unsplit match (`src/db/allocations.ts`), so a claimed parent is not selected at all.
       A cost bound to one part of a RECEIPT, or of a split whose sign the bank reversed, claims nothing here, as on an
       unsplit row. */
    select tx.id, null, tx.user_id, tx.account_id, tx.date, tx.amount, tx.currency, tx.category_id,
           tx.is_internal, tx.transfer_peer_account_id, tx.description, tx.counterparty, tx.security_id, 0,
           null, null, tx.movement, tx.quantity
      from transactions tx
     where tx.user_id = @userId
       and tx.id in (select sp.transaction_id from transaction_splits sp where sp.user_id = @userId)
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
  /* EVERY JOIN IS USER-SCOPED, NOT JUST THE WHERE CLAUSE. A transaction must
     not pick up another user's category name or bucket, which would rebucket
     their cashflow with no error anywhere. A join condition is the one place a
     scoped query leaks while the WHERE clause still looks right. */
  join accounts a         on a.id = t.account_id                  and a.user_id = t.user_id
  left join categories c  on c.id = t.category_id                 and c.user_id = t.user_id
  left join accounts peer on peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
 where t.user_id = @userId
   and t.date <= @through
   and t.is_internal = 0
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
         coalesce(a.institution, '') in (select value from json_each(@brokers))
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
      -- Already the reader's money. See the note above on why this branch pays
      -- for itself twelve thousand times over.
      when allocated.quote = @base then allocated.spent
      else allocated.spent
           / (case when allocated.quote = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = allocated.quote
                   and fx.date <= allocated.on_date
                 order by fx.date desc
                 limit 1
             ) end)
           * (case when @base = 'EUR' then 1.0 else (
                select fx.rate from fx_rates fx
                 where fx.quote = @base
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
    sum(case when raw_amount is not null and base_amount is null then 1 else 0 end)
      as unconverted,
    /* OF THOSE, HOW MANY WERE MONEY OUT. A refund no rate converts is short too, and `unconverted` says so,
       but it is not proof that the source's month was imported: only a debit is. The rollup reads this. */
    sum(case when raw_amount < 0 and base_amount is null then 1 else 0 end)
      as unconverted_debits,
    /* HOW MANY ROWS WERE MONEY IN, converted or not. The rollup says a month's refunds cover its spending
       only when one exists: a group that nets to nothing because its only row is a zero has none. */
    sum(case when raw_amount > 0 then 1 else 0 end)
      as refunds,
    null as day,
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
    sum(case when raw_amount is not null and base_amount is null then 1 else 0 end) as unconverted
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
    null as category_id,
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
