-- The distinct currencies this scope's accounts are denominated in. SQLite.
--
-- DISTINCT OVER THE COLUMN RATHER THAN A GROUP BY, because nothing is being
-- aggregated: the question is which codes appear, not how many accounts each
-- one has. `./account-totals.sql` is the read that answers the second question
-- and it is a LEFT JOIN over every transaction to do it — far too much work to
-- reach eleven strings, which is why this file exists beside it.
--
-- ORDERED, UNLIKE THE FX READ. `src/domain/global.ts` § rates() is explicit
-- that it does NOT order, because `fxRatesFrom` owns that invariant and an
-- ORDER BY there would invite the next reader to delete the sort. Nothing owns
-- an ordering here, so an arbitrary one would be a different answer on each
-- adapter for no reason — `currencyOptions` re-sorts by its own three keys
-- either way, and a stable answer is easier to reason about than a lucky one.
select distinct a.currency as "currency"
  from accounts a
 where a.user_id = @userId
 order by a.currency
