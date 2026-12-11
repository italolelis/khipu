-- What the filtered set comes to, per currency, and how many rows. Postgres.
--
-- The SQLite copy carries the shared argument: why the count and the money come
-- from one grouped read, why the totals are never summed across currencies, why
-- every predicate is `(the parameter is absent OR the predicate)` and what that
-- bought, why `'none'` is its own branch, and why the text search folds case.
--
-- ---------------------------------------------------------------------------
-- FOUR THINGS DIFFER, AND TWO OF THEM ARE THE REASON THIS FILE WAS DERIVED
-- RATHER THAN TRANSLITERATED.
--
-- ONE, `$1`…`$9` FOR THE NAMED PARAMETERS, each repeated where SQLite binds a
-- name once. The order is fixed by `postgresReporting` and is the field order of
-- `TransactionQuery`: user, view, q, categoryId, accountId, from, to, direction,
-- kind.
--
-- TWO, `::text` ON EVERY PARAMETER THAT IS COMPARED AGAINST `NULL`, AND WITHOUT
-- IT THE STATEMENT DOES NOT PREPARE AT ALL. `($5 is null or t.account_id = $5)`
-- is `ERROR: could not determine data type of parameter $5` — Postgres infers a
-- parameter's type from its use, and `is null` constrains nothing. Checked by
-- running it, which is how the message above is quoted verbatim. SQLite needs no
-- annotation because a parameter has no type there until it is bound. `$2` is
-- NOT cast, because it is compared against a string literal and is never null:
-- the view is always one of three words.
--
-- THREE, `t.is_internal = false` AND `= true` RATHER THAN `= 0` AND `= 1`.
-- `is_internal` is a real `boolean` here against an `integer` there, and the
-- integer form is not a slightly wrong answer: it is
-- `operator does not exist: boolean = integer`, which AGENTS.md records as a hard
-- error every `integer(…, { mode: "boolean" })` column has.
--
-- FOUR, `count(*)::int`. `count` is `bigint` and `pg` returns a `bigint` as a
-- STRING, so without the cast the page's total — which is the SUM of these
-- counts — would be a string concatenation. `sum(t.amount)` needs no cast:
-- `sum` over `double precision` is `double precision`, which is what ADR-0004's
-- refusal to make money `numeric` buys.
--
-- ---------------------------------------------------------------------------
-- AND TWO THINGS THAT LOOKED LIKE DIFFERENCES AND ARE NOT, CHECKED BY RUNNING
-- THEM. A `WITH RECURSIVE` inside an `IN (…)` subquery is accepted in both
-- dialects — it does not have to be hoisted to the top-level `WITH`. And
-- `'%' || $3 || '%'` concatenates in both; `||` is not Postgres's `OR`.
select
  t.currency       as "currency",
  count(*)::int    as "transactions",
  sum(t.amount)    as "amount"
from transactions t
where t.user_id = $1
  -- The tab, as a predicate. See the SQLite copy on why a split transaction
  -- must not read as uncategorised.
  and ($2 <> 'uncategorised' or (
        t.category_id is null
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
      ))
  and ($2 <> 'internal' or t.is_internal = true)
  and ($3::text is null or (
        lower(t.description) like lower('%' || $3 || '%')
        or lower(coalesce(t.counterparty, '')) like lower('%' || $3 || '%')
      ))
  -- A parent category means the parent and everything beneath it (khipu-private#74).
  -- `./category-subtree.sql` carries the walk's argument; it is inline here
  -- because a `.sql` file cannot include another and stay one `sqlc` can read.
  and ($4::text is null
       or ($4 = 'none' and (
             t.category_id is null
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
             and coalesce(t.movement, '') <> 'trade'
             and (t.quantity is null or t.amount < 0)
           ))
       or ($4 <> 'none' and t.category_id in (
             with recursive subtree(id) as (
               select c.id from categories c
                where c.user_id = $1 and c.id = $4
               union
               select c.id from categories c
                 join subtree s on c.parent_id = s.id
                where c.user_id = $1
             )
             select id from subtree
           )))
  and ($5::text is null or t.account_id = $5)
  and ($6::text is null or t.date >= $6)
  and ($7::text is null or t.date <= $7)
  and ($9::text is null or (t.security_id is not null and t.amount > 0))
  and ($10::text is null or t.category_id in (
        select c.id from categories c where c.user_id = $1 and c.bucket = $10
      ))
  and ($8::text is null
       or ($8 = 'in' and t.amount > 0)
       or ($8 = 'out' and t.amount < 0))
  /* A BUCKET OR A DIRECTION IS A QUESTION ABOUT MONEY THAT COUNTED, so it leaves out the legs
     of a move between the reader's own accounts, which every figure the Overview tiles
     link from leaves out too. Without this a "Discretionary" link listed transfers filed
     under a variable Category and totalled more than the tile. The Internal tab keeps
     them, narrowed or not, because that is where they are looked for. */
  and ($2 = 'internal' or ($10::text is null and $8::text is null) or t.is_internal = false)
group by t.currency
order by t.currency
