-- The three tab counts. SQLite.
--
-- THEY IGNORE EVERY OTHER FILTER, AND THE SIGNATURE IS WHAT ENFORCES IT. A tab
-- is a place to go, so a count that shrank as the reader typed in the search box
-- would be a count of something its own label does not describe. This read takes
-- no `TransactionQuery` at all — not the same query run three times with the
-- other predicates dropped — because a parameter nobody may pass is easier to
-- keep true than a convention nobody may break.
--
-- THREE SUBQUERIES IN ONE STATEMENT, which is `./counts.sql`'s shape and its
-- argument: the caller renders all three or none, and three round trips would be
-- three checkouts from the Postgres pool for the other dialect on a path that
-- runs on every load of the transactions page.
--
-- `all` IS A REAL COUNT AND NOT THE LENGTH OF A WINDOW, which is the whole
-- reason these are counts at all. The tab used to say "all 2000" over a page
-- that had fetched the most recent two thousand of 10,000 rows — a cap that read
-- as a total, with 80% of the history simply absent from the UI.
--
-- THE `uncategorised` PREDICATE IS THE SAME ONE THE FILTER USES, and it has to
-- be: a tab whose count and whose contents disagreed would send a reader looking
-- for four transactions that are not there. A split transaction's own
-- `category_id` is deliberately null because the parts carry the categories, so
-- without the `not exists` every split payment reads as uncategorised, joins
-- this count, and nags for ever about work already done.
select
  (select count(*) from transactions t
    where t.user_id = @userId) as "all",
  (select count(*) from transactions t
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
      and (t.quantity is null or t.amount < 0)) as "uncategorised",
  (select count(*) from transactions t
    where t.user_id = @userId
      and t.is_internal = 1) as "internal"
