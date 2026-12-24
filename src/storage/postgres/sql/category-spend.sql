-- Spending per month, per category, converted. Postgres.
--
-- The SQLite copy carries the shared argument and the four ways this read
-- differs from `./monthly-spend.sql`. None of it is restated here.
--
-- ---------------------------------------------------------------------------
-- FIVE THINGS DIFFER BETWEEN THE DIALECTS, and each was run against both
-- servers rather than reasoned about — a transliteration of the SQLite file is
-- exactly what khipu-private#145 refuses.
--
-- ONE, `$1` AND `$2` FOR `@userId` AND `@base`. Postgres will repeat a numbered
-- placeholder, which is why `$2` simply appears three times below where SQLite
-- needs a named parameter to bind one value once.
--
-- TWO, `t.is_internal = false` AND NOT `= 0`. `is_internal` is `integer` on
-- SQLite and a real `boolean` here. `= 0` is not a slightly wrong answer, it is
-- `operator does not exist: boolean = integer`. SQLite does accept `= false`, so
-- one spelling for both files was available and was rejected: each file should
-- read as the dialect it is.
--
-- THREE, THE `HAVING` REPEATS THE AGGREGATE RATHER THAN NAMING THE OUTPUT
-- ALIAS, AND THE MUTATION THAT PROVES IT WAS RUN. Replace
-- `having sum(base_amount) > 0` with `having spent > 0` and this adapter
-- refuses the statement outright:
--
--     column "converted.spent" must appear in the GROUP BY clause
--     or be used in an aggregate function
--
-- — because `spent` binds the ungrouped SOURCE column of the CTE, not the
-- output. On SQLite the identical mutation is accepted silently and all
-- forty-seven budget assertions stay green, which is the half AGENTS.md calls
-- the dangerous one. With nothing shadowing the name Postgres says `column
-- "spent" does not exist` instead; both were measured.
--
-- AND THE GROUPING KEYS ARE CTE COLUMNS FOR THE SAME REASON. Postgres resolves
-- a name in `GROUP BY` to an INPUT column in preference to an output one. The
-- two statements this file replaces grouped by an alias called `month`; that one
-- happened to be safe, because no table in the query has a `month` column, and
-- `bucket` in the same clause would not have been. Naming real columns is what
-- makes the question not arise in either dialect.
--
-- FOUR, NO CAST ANYWHERE, AND THAT IS WORTH STATING BECAUSE MOST FILES IN THIS
-- DIRECTORY NEED ONE. `sum(base_amount)` is `sum` over `double precision`,
-- which is `double precision` — `sum` is `numeric` only for `numeric` and
-- integer inputs, and `pg` returns `numeric` as a string. That is precisely
-- what ADR-0004's refusal to make money `numeric` buys. There is no `count(*)`
-- in this query at all, which is why there is no `::int`.
--
--
-- FIVE, THE `allocation_rows` FENCE, which the SQLite copy does not have and
-- must not grow. Same reason as `./monthly-spend.sql` item six, same measured
-- cause, and the SQLite cure is the opposite one — see there.
-- ---------------------------------------------------------------------------
-- AND THREE THINGS THAT LOOKED LIKE DIFFERENCES AND ARE NOT, checked rather
-- than assumed. `substr(text, int, int)` is standard and identical. Unary minus
-- on `double precision` is identical. And a correlated scalar subquery with
-- `order by … limit 1` inside a CTE, with a bound parameter in its WHERE
-- clause, plans and answers the same way — which is the whole of the FX lookup.
with
/* ONE PASS OVER THE ALLOCATIONS VIEW. The same fence, for the same reason, as
   `monthly-spend.sql` — read its version of this comment for the measurement
   and the floating-point note; this file is the same query grouped by category
   instead of by institution, and it had the same defect.

   MEASURED SEPARATELY, BECAUSE "THE SAME SHAPE" IS NOT EVIDENCE: ~860 ms
   before the fence and ~141 ms after, three runs each, standalone against a
   copy of a real database returning the same 940 rows. Inside the app the same
   query profiled at 449 ms, lower because the caller arrives with the pages
   already in `shared_buffers` — both numbers are real and they measure
   different things, which is why the standalone pair is the one quoted here.
   `/budget` went 1244 ms to 537 ms end to end.

   ITS OWN DELTA WAS CHECKED RATHER THAN INHERITED. `./monthly-spend.sql`'s
   float note is about ITS output; this query was compared against its own
   previous version over the real data: 940 rows both sides, 134 differing, the
   largest by 4.5e-13, none by more than 0.005. Same cause, same order of
   magnitude, separately measured.

   Predicates are copied rather than moved, and the two that read the joined
   `categories` and `accounts` rows stay outside where they can.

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
    c.id                             as category_id,
    c.name                           as name,
    c.bucket                         as bucket,
    substr(t.date, 1, 7)             as month,
    t.amount                         as raw_amount,
    -t.amount                        as spent,
    -- The alias table, rendered. See the SQLite copy.
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.date                           as on_date
  from allocation_rows t
  -- Both joins are user-scoped, not just the WHERE clause. See the SQLite copy.
  join categories c on c.id = t.category_id and c.user_id = t.user_id
  join accounts a   on a.id = t.account_id  and a.user_id = t.user_id
 where t.user_id = $1
   and t.is_internal = false
   and c.bucket <> 'income'
   and t.claimed_by_kind is null
   /* A CREDIT FILED UNDER A SPENDING CATEGORY IS A REFUND, on a bank account as on a
      card: it reduces the Category it came out of rather than vanishing from here
      and clearing the income floor (`./monthly-income.sql` leaves it out). It needs
      a Category, because an unfiled credit is still judged by that floor, and it
      cannot be a share row: a sale is the depot changing shape and is folded as a
      trade or left out. A month where refunds exceed the Category's spending drops
      the Category, as a card's already does (the HAVING keeps positive totals).
      The Category's bucket is already known not to be income, so a credit under an
      invest Category nets against saving in the same month. */
   and (t.amount < 0 or a.kind = 'credit'
        or (t.movement is null and t.quantity is null))
   /* A BROKER'S OWN DEPOSIT OR WITHDRAWAL IS NOT SPENDING. It is the owner moving
      own money between a bank and a broker, and a Withdrawal with no bank leg
      imported would otherwise sit here as an uncategorised outflow. Matched on the
      account's institution (bound as an array — see `./monthly-income.sql`, which
      leaves the same rows out of income) and the line's own words. The same
      predicate is in `./category-spend.sql` and `./uncategorised-spend.sql`, and
      they must stay identical: Cashflow and Categories show these totals side by
      side. */
   and not (
     coalesce(a.institution, '') = any($3)
     and (lower(t.description) like 'deposit%' or lower(t.description) like 'withdrawal%')
   )
   -- A SHARE TRADE HAS NO CATEGORY LINE HERE. `./monthly-spend.sql` folds a month's trades into one net
   -- investing figure (buys minus sells, carried); a categorised buy counted whole would put the gross
   -- purchase back in. The predicate is the same in all three spend files.
   and coalesce(t.movement, '') <> 'trade'
   -- A DIVIDEND, ITS REVERSAL AND ITS WITHHOLDING TAX ARE INCOME (see `./monthly-income.sql`), never spend.
   and not (
     lower(t.description) like 'dividend%'
     and lower(t.description) not like 'dividend tax%'
     and lower(t.description) not like 'dividend reinvest%'
     and t.movement is null
   )
   and not (lower(t.description) like 'dividend tax%' and t.movement is null)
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
)
select
  category_id as "categoryId",
  name        as "name",
  bucket      as "bucket",
  month       as "month",
  sum(base_amount) as "spent"
from converted
group by category_id, name, bucket, month
having sum(base_amount) > 0
-- `name` BEFORE `category_id` — see the SQLite copy. An id is a random UUID, so
-- ordering on it alone is deterministic for one dataset and meaningless across
-- two, which is how the parity assertion first failed: identical figures, in an
-- order that flipped because the two runs minted different ids.
order by month, name, category_id
