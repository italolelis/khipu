-- Every share movement stored against a set of accounts, oldest first. SQLite.
--
-- WHY THE IMPORTER READS THESE BACK — the whole of khipu-private#83. An adapter that DERIVES
-- positions can only speak for the rows it was given, so a partial export
-- reconstructs a smaller depot than the real one and the wholesale replace
-- makes that the new truth. Reading back from the database changes the question
-- from "what does this file say" to "what does everything known say", which a
-- partial export can only add to.
--
-- THE ACCOUNT SET IS ONE BOUND PARAMETER, AS JSON, AND THAT IS THIS DIALECT'S
-- HALF OF THE ONE REAL DIVERGENCE IN THIS QUERY. A `.sql` file cannot hold an
-- `IN (?,?,?)` whose length changes per call and still be a file `sqlc` can be
-- pointed at, and building the placeholder list in TypeScript would put query
-- text back in the layer this one exists to take it out of. SQLite has no array
-- type, so the list arrives as a JSON array and `json_each` turns it back into
-- rows. Postgres binds a real `text[]` and uses `= any($2)`; see the Postgres
-- copy. Two idioms, one answer.
--
-- AN EMPTY LIST THEREFORE RETURNS NO ROWS, which is the safe direction and not
-- an accident of the idiom: `json_each('[]')` yields nothing, so the subquery is
-- empty and `IN` is false for every row. The caller reads this to REBUILD a
-- depot and then replace it, so "no accounts" answering "every movement you
-- have ever made" would rebuild one source's depot out of another's history.
--
-- ORDERED BY `date` THEN `id`, AND THE TIE-BREAK IS LOAD-BEARING. The
-- accumulator in `src/lib/sources/positions.ts` folds these in sequence and its
-- cost arithmetic is not commutative across a sell — two rows on one day in the
-- wrong order value the disposal against the wrong average. Both columns are
-- `NOT NULL`, so the NULLs-first-on-SQLite divergence cannot reach this clause.
--
-- `security_id IS NOT NULL AND quantity IS NOT NULL` IS WHAT MAKES A ROW A
-- SHARE MOVEMENT. A cash transaction has neither, and a row with one but not
-- the other cannot be folded into a position at all — it would contribute a
-- cost with no shares or shares with no identity.
select
  t.security_id     as "securityId",
  t.account_id      as "accountId",
  t.date            as "date",
  t.quantity        as "quantity",
  t.price_per_share as "pricePerShare",
  t.amount          as "amount",
  t.description     as "description"
from transactions t
where t.user_id = @userId
  and t.account_id in (select value from json_each(@accountIds))
  and t.security_id is not null
  and t.quantity is not null
order by t.date, t.id
