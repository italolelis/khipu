-- One page of the filtered set, newest first. SQLite.
--
-- THE SAME NINE PREDICATES AS `./transaction-matches.sql`, AND EVERY ARGUMENT
-- FOR THEM IS THERE. Read that file for why each is
-- `(the parameter is absent OR the predicate)`, why `'none'` is its own branch
-- rather than an id, why the category filter walks the tree, and why the text
-- search folds case on both sides.
--
-- WHY THE CLAUSE IS REPEATED RATHER THAN SHARED. A `.sql` file cannot include
-- another and stay a file `sqlc` can be pointed at, which is the whole reason
-- ADR-0004 puts these queries on disk. So the duplication is the price of the
-- artifact, and it is bounded: the two files are the same nine predicates, and
-- the property that matters — that the count and the page describe the same set
-- — is asserted rather than inspected. `subtree.test.ts` pages the whole set and
-- checks that no row appears twice and none is dropped, which is the assertion a
-- diverged clause fails.
--
-- ---------------------------------------------------------------------------
-- `limit` AND `offset` RATHER THAN A KEYSET CURSOR, AND THE TRADE IS MEASURED.
--
-- Keyset avoids the scan `OFFSET` does and is the right answer at millions of
-- rows — it also cannot jump to a page, which is most of what a transaction list
-- is for. Against a large table the deepest page of 10,000 rows returns in
-- about a millisecond, because `tx_date` covers the sort. Choosing the more
-- complex algorithm for a cost that is not there would be the wrong trade, and
-- `src/lib/transactions/__tests__` holds the measurement so the day it stops
-- being true it fails.
--
-- ONE PAGE IS WHAT GOES INTO MEMORY, NOT A WINDOW OVER SOMETHING LARGER. The
-- design this replaced read the most recent 2,000 rows and filtered them in the
-- browser: on a real database that is 2,000 of 10,000, so 80% of the history was
-- not merely slow to reach but ABSENT — and the tab labelled "all 2000" read as a
-- total when it was a cap.
--
-- `t.id desc` BREAKS THE TIE ON `t.date`, WHICH IS A DAY AND HOLDS MANY ROWS.
-- Without it a row can appear on two pages and another on none, because `OFFSET`
-- cuts a sequence the server was free to produce in any order. It is also what
-- lets the parity suite compare the two adapters row for row.
--
-- THE THREE FLAGS ARE PROJECTED RAW AND WIDENED IN `../reporting.ts`.
-- `is_internal`, `manual_category` and `is_manual` are `integer` here and real
-- `boolean` on Postgres, and there is no expression in SQLite SQL that produces
-- a boolean — so the coercion happens on exactly one side and this is the side
-- that cannot express one. Every write on this adapter already does the same
-- thing one level down, inside Drizzle's `integer(…, { mode: "boolean" })`.
select
  t.id              as "id",
  t.date            as "date",
  t.amount          as "amount",
  t.currency        as "currency",
  t.description     as "description",
  t.counterparty    as "counterparty",
  t.category_id     as "categoryId",
  t.account_id      as "accountId",
  t.is_internal     as "isInternal",
  t.manual_category as "manualCategory",
  t.is_manual       as "isManual",
  t.note            as "note",
  t.subscription_id as "subscriptionId",
  t.country         as "country",
  t.original_amount   as "originalAmount",
  t.original_currency as "originalCurrency"
from transactions t
where t.user_id = @userId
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
  and (@q is null or (
        lower(t.description) like lower('%' || @q || '%')
        or lower(coalesce(t.counterparty, '')) like lower('%' || @q || '%')
      ))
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
  /* THE KEYSET FORM (khipu-private#243): strictly after (date, id) in the list's own order.
     `date` is NOT NULL, so no `coalesce` is needed and `tx_date` still covers
     the sort; a nullable key added later must be `coalesce`d on BOTH sides, since
     NULLs sort first on SQLite and last on Postgres. Absent `@afterDate` is the
     offset form the screen uses, unchanged. */
  and (@afterDate is null
       or t.date < @afterDate
       or (t.date = @afterDate and t.id < @afterId))
order by t.date desc, t.id desc
limit @limit offset @offset
