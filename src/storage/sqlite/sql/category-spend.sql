-- Spending per month, per category, converted. SQLite.
--
-- `./monthly-spend.sql` ONE AXIS NARROWER, AND EVERYTHING SHARED IS ARGUED
-- THERE: why the allocations view rather than the transactions table, why two
-- CTEs rather than one flat select, why the base currency is a bound parameter
-- rather than an inlined literal, what the `1.0` in each rate expression buys,
-- why the short-circuit on the first branch is measured rather than tidy, and
-- what each predicate in the WHERE clause is defending against. Read that file
-- first; only the differences are below.
--
-- ---------------------------------------------------------------------------
-- FOUR THINGS DIFFER FROM THE ROLLUP'S COPY.
--
-- ONE, THERE IS NO INSTITUTION AXIS. A budget is not per bank. The rollup groups
-- by institution because that is what the `coversSources` shadowing matches on;
-- nothing here shadows anything.
--
-- TWO, THE CATEGORY JOIN IS INNER. The rollup LEFT JOINs and synthesises a name
-- — `Into <broker>` for an uncategorised transfer into a brokerage, and
-- `Uncategorised` for the rest — because a cashflow chart has to account for
-- every euro. This read sets budget proposals and per-category statistics, and
-- there is no budget to set on a category that does not exist. An outer join
-- would put a row keyed on a null id into `categoryStats`, which walks the
-- category list and would never find it.
--
-- THREE, AN INCOME CATEGORY IS EXCLUDED OUTRIGHT rather than by the rollup's
-- `coalesce(c.bucket, '') <> 'income'`. The join is inner, so `c.bucket` cannot
-- be null and the coalesce would be dead. A salary is not a cost to budget, and
-- its sign would make every statistic here negative.
--
-- FOUR, THE `HAVING` KEEPS ONLY WHAT SPENT SOMETHING, AND THAT IS A KNOWN
-- LIMITATION RATHER THAN A BETTER ANSWER. The rollup's copy keeps a group whose
-- every row was unconvertible, carrying an `unconverted` count, so a month can
-- report that it is short rather than vanishing. This file does not, because the
-- callers have nowhere to print such a count — so a category whose whole history
-- is in a currency with no published rate is simply absent from the budget
-- figures. That is the behaviour of the two queries this replaces, preserved
-- deliberately: closing the gap means a second figure on every budget screen and
-- is not this batch's change. What IS asserted is that the two adapters are
-- absent in the same way.
--
-- ---------------------------------------------------------------------------
-- AND IT IS ONE FILE WHERE THERE WERE TWO STATEMENTS, which is the change worth
-- naming. `categoryStats` and `proposeBudgets` each built their own copy of this
-- query in a TypeScript template literal, differing only in whether they
-- selected `c.bucket` — two renderings of one conversion rule, and the comment
-- on the second one records that it had once been short a predicate the first
-- had ("And here too, though the ticket named only the two above"). One read
-- cannot be short a predicate the other has.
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
    c.id                             as category_id,
    c.name                           as name,
    c.bucket                         as bucket,
    substr(t.date, 1, 7)             as month,
    /* CARRIED THROUGH SO A MISSING RATE CAN BE TOLD FROM A MISSING AMOUNT.
       Unused by the HAVING below — see the fourth difference above — and kept
       because the alternative is a `converted` CTE whose shape differs from the
       rollup's for no reason a reader could see. */
    t.amount                         as raw_amount,
    /* NEGATED HERE, ONCE. Spending is money out, so a line of 2,000 is 2,000
       spent; the sign flip belongs with the projection rather than inside the
       conversion, where the shape this replaced repeated it three times. */
    -t.amount                        as spent,
    /* THE ALIAS TABLE, RENDERED. GBp and GBX are London quoting pence;
       USDT and USDC stand in for USD, which `src/lib/money/currency.ts` argues
       is a stated simplification rather than a free one. */
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                              as quote,
    t.date                           as on_date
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
  /* BOTH JOINS ARE USER-SCOPED, NOT JUST THE WHERE CLAUSE. A transaction must
     not pick up another user's category name or bucket, which would re-bucket
     their budget figures with no error anywhere. A join condition is the one
     place a scoped query leaks while the WHERE clause still looks right. */
  join categories c on c.id = t.category_id and c.user_id = t.user_id
  join accounts a   on a.id = t.account_id  and a.user_id = t.user_id
 where t.user_id = @userId
   and t.is_internal = 0
   and c.bucket <> 'income'
   /* A CLAIMED ALLOCATION IS NOT SPENDING. Something else in the app has taken
      it as its own — a property bought an asset rather than consuming the money
      — and a transfer duty averaged into a typical month reported a five-figure
      month nobody had. ON THE KIND, NOT ON A PARTICULAR CLAIMER: whatever claims
      an allocation next already accounts for that euro somewhere. */
   and t.claimed_by_kind is null
   /* Money out everywhere, PLUS every non-internal movement on a credit card. A
      positive on a card is a refund, never earnings, so it belongs here
      reducing the category it originally inflated. */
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
     coalesce(a.institution, '') in (select value from json_each(@brokers))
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
      -- Already the reader's money. See `./monthly-spend.sql` on why this
      -- branch pays for itself twelve thousand times over.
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
)
select
  category_id as "categoryId",
  name        as "name",
  bucket      as "bucket",
  month       as "month",
  sum(base_amount) as "spent"
from converted
/* GROUPED BY REAL COLUMNS OF `converted`, AND THE `HAVING` REPEATS THE
   AGGREGATE RATHER THAN NAMING THE OUTPUT ALIAS. Both halves of the recorded
   trap are unreachable this way rather than worked around, and the mutation
   that proves it was run: replace `having sum(base_amount) > 0` with
   `having spent > 0` and SQLITE ACCEPTS IT SILENTLY — forty-seven budget
   assertions stay green, because `spent` binds the CTE's own ungrouped column
   and happens to have the same sign. Postgres refuses the same statement with
   `column "converted.spent" must appear in the GROUP BY clause`. The silent half
   is this one, which is why the expression is written out.

   THE STATEMENT THIS REPLACED got round the same trap by interpolating the whole
   conversion expression into its HAVING, twice in one query and three times in
   another — which worked, and left the next person to touch it one edit away
   from a silently merged group. `./monthly-spend.sql` has the measurements for
   the `GROUP BY` half. */
group by category_id, name, bucket, month
having sum(base_amount) > 0
/* ORDERED SO THE TWO ADAPTERS RETURN THE SAME ROWS IN THE SAME SEQUENCE. The
   callers fold these into maps and sort the months themselves, so this buys
   nothing on screen; it buys a parity suite that can compare row for row.

   `name` BEFORE `category_id`, AND THAT IS NOT COSMETIC. An id is a random UUID,
   so `order by month, category_id` is deterministic for one dataset and
   MEANINGLESS across two — which is how the parity assertion first failed:
   identical figures, in an order that flipped because the two runs minted
   different ids. `category_id` stays as the last key because two categories can
   share a name and something has to break the tie. */
order by month, name, category_id
