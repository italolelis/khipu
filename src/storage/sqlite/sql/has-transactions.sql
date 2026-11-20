-- Whether this scope has a single transaction. SQLite.
--
-- NOT `counts()`, THOUGH THAT ALREADY COUNTS TRANSACTIONS. Onboarding asks this
-- on paths that want nothing else, and `./counts.sql` is four subqueries over
-- four tables — three of them read to be discarded.
--
-- `exists` RATHER THAN `count(*) > 0`, which is what this replaced. A count
-- scans every matching row to produce a number the caller reduces to a boolean;
-- `exists` stops at the first. On a large database that is thirteen thousand rows
-- against one.
--
-- IT RETURNS 0 OR 1 AND THE ADAPTER MAKES IT A BOOLEAN. SQLite has no boolean
-- type, so there is nothing else this can return — and the Postgres copy
-- returns a real `boolean`, which is the one shape difference in this pair.
-- `store-parity.test.ts` asserts the runtime type on whichever adapter is
-- configured, which is the assertion that would catch one of them drifting.
select exists (
  select 1 from transactions t where t.user_id = @userId
) as "any"
