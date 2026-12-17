-- What the filtered set comes to, per currency, and how many rows. SQLite.
--
-- ONE READ FOR THE HEADER'S COUNT AND THE FOOTER'S TOTAL, WHICH IS THE POINT.
-- The header says "1,635 matches" and the footer prints a total, and they have
-- disagreed twice. First the footer summed the fifty rows it happened to be
-- rendering, in the same bold as a real total — AGENTS.md § A paginated table:
-- "Table totals belong to the FILTERED set, never the visible page." Then they
-- were two statements over one clause, which is better and is still two places
-- for a predicate to be edited into one of. Grouped by currency, the total is
-- the SUM of these counts, so the two figures cannot describe different sets even
-- in principle.
--
-- GROUPED BY CURRENCY AND NEVER SUMMED ACROSS IT, because a single figure across
-- currencies is the 1:1 assumption that put R$10,000 on the cashflow chart as
-- €10,000. One entry is a total the footer can print; more than one is a fact it
-- has to report instead. Deliberately not converted: the FX table has no
-- business in the browser, and these rows each already carry their own currency.
--
-- ---------------------------------------------------------------------------
-- EVERY PREDICATE IS `(the parameter is absent OR the predicate)`, AND THAT IS
-- WHAT MADE THIS A FILE AT ALL.
--
-- The clause used to be built by pushing strings onto an array and joining them,
-- with the category subtree expanded into `IN (?, ?, ?)` — so the SQL text
-- differed per request and the bound arguments had to be kept in step with it by
-- hand. ADR-0004 wants these queries to be files `sqlc` can be pointed at, and a
-- query assembled at runtime is not one. The cost is that every filter is
-- evaluated on every request; the benefit is that the count, the page and the
-- totals are provably the same clause, which is what this page has already
-- shipped wrong once.
--
-- NULL MEANS "DO NOT FILTER ON THIS". No column here has a null worth searching
-- for, so the two readings cannot collide — except on `@categoryId`, which is
-- why `'none'` is spelled out as its own branch below.
--
-- ---------------------------------------------------------------------------
-- `lower(…) like lower(…)` AND NOT A BARE `like`, AND THIS IS A DIALECT
-- DIVERGENCE THE MIGRATION CLOSES RATHER THAN ONE IT WORKS AROUND.
--
-- SQLite's `LIKE` is case-insensitive for ASCII by default; Postgres's is case
-- sensitive. Measured on both: `'NETFLIX' like '%netflix%'` is TRUE on SQLite and
-- FALSE on Postgres. The statement this replaces used a bare `LIKE`, so a reader
-- searching "netflix" found every row on the test store and would have found
-- none in production — no error, an empty table, and nothing on screen to say
-- the search had been taken literally.
--
-- `lower()` ON BOTH SIDES MAKES THEM AGREE FOR ASCII AND NOT FOR ANYTHING ELSE,
-- and the residue is stated rather than papered over. SQLite's `lower()` folds
-- ASCII only; Postgres's is locale-aware. So `lower('NÜRNBERGER') like
-- lower('%nürnberger%')` is FALSE here and TRUE there — measured, both servers.
-- Postgres therefore matches a strict superset, which is the direction
-- `src/lib/rules.ts` already argues for on its own matcher ("prefer to match
-- rather than miss"), and exact parity is not reachable with `LIKE` at all.
-- `ILIKE` was rejected for the same reason: it is Postgres-only, and it would
-- widen the gap rather than close it.
select
  t.currency       as "currency",
  count(*)         as "transactions",
  sum(t.amount)    as "amount"
from transactions t
where t.user_id = @userId
  /* THE TAB, AS A PREDICATE. `uncategorised` means GENUINELY unfiled: a split
     transaction's own `category_id` is deliberately null because the parts carry
     the categories, so without the `not exists` every split payment reads as
     uncategorised — it joins the "needs attention" count and nags for ever about
     work already done.

     THE SAME HOLDS FOR A TOP-UP INTO A BROKER. `./monthly-spend.sql` files a
     countable outflow whose transfer peer is a brokerage or pension as "Into
     <broker>", invest bucket, with no rule — so this tab listing it said the
     opposite of Cashflow about the same euros. `./uncategorised-spend.sql`
     carries the case; every copy of this predicate has the clause, in both
     dialects, and `transfers.test.ts` asks each read. */
  and (@view <> 'uncategorised' or (
        t.category_id is null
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
      ))
  and (@view <> 'internal' or t.is_internal = 1)
  -- Both fields, because a reader searching "netflix" does not know or care
  -- which column their bank put it in. See the header on `lower()`.
  and (@q is null or (
        lower(t.description) like lower('%' || @q || '%')
        or lower(coalesce(t.counterparty, '')) like lower('%' || @q || '%')
      ))
  /* A PARENT CATEGORY MEANS THE PARENT AND EVERYTHING BENEATH IT (khipu-private#74). This was
     `t.category_id = ?`, which answers a question nobody asked — "what did I
     file on Food & drinks ITSELF" — and returned none of the Coffee somebody had
     just filed under it. `./category-subtree.sql` carries the walk's argument;
     it is repeated inline here because a `.sql` file cannot include another and
     still be a file `sqlc` can read.

     `'none'` NEVER REACHES THE WALK. It is a predicate wearing an id's clothes,
     and looking it up would make the answer depend on whether a category
     happened to be called that. */
  and (@categoryId is null
       or (@categoryId = 'none' and (
             t.category_id is null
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
             and coalesce(t.movement, '') <> 'trade'
             and (t.quantity is null or t.amount < 0)
           ))
       or (@categoryId <> 'none' and t.category_id in (
             with recursive subtree(id) as (
               select c.id from categories c
                where c.user_id = @userId and c.id = @categoryId
               union
               select c.id from categories c
                 join subtree s on c.parent_id = s.id
                where c.user_id = @userId
             )
             select id from subtree
           )))
  and (@accountId is null or t.account_id = @accountId)
  and (@from is null or t.date >= @from)
  and (@to is null or t.date <= @to)
  /* A DIVIDEND IS AN INFLOW ATTACHED TO A SECURITY — neither "income" nor a
     trade, and the only unbounded dividend set in the app. The payers table
     aggregates 276 payments into 116 rows; until this existed there was nowhere
     to see the payments themselves. */
  and (@kind is null or (t.security_id is not null and t.amount > 0))
  and (@bucket is null or t.category_id in (
        select c.id from categories c where c.user_id = @userId and c.bucket = @bucket
      ))
  and (@direction is null
       or (@direction = 'in' and t.amount > 0)
       or (@direction = 'out' and t.amount < 0))
  /* A BUCKET OR A DIRECTION IS A QUESTION ABOUT MONEY THAT COUNTED, so it leaves out the legs
     of a move between the reader's own accounts, which every figure the Overview tiles
     link from leaves out too. Without this a "Discretionary" link listed transfers filed
     under a variable Category and totalled more than the tile. The Internal tab keeps
     them, narrowed or not, because that is where they are looked for. */
  and (@view = 'internal' or (@bucket is null and @direction is null) or t.is_internal = 0)
group by t.currency
order by t.currency
