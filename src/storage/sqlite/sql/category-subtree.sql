-- This category and everything filed under it. SQLite.
--
-- THE FIRST RECURSIVE QUERY IN THIS DIRECTORY, AND THE TICKET SAYS WHY IT IS THE
-- HARD PART: "recategorisation and the category tree are recursive-query
-- territory, and the two dialects differ in how they express that — those
-- queries need deriving on Postgres, not transliterating." Both files were
-- derived by running them against both servers; the measurements are below
-- rather than the reasoning that would have produced them.
--
-- ---------------------------------------------------------------------------
-- WHY A WALK AT ALL, WHEN CATEGORIES NEST ONE LEVEL DEEP.
--
-- Because the RULE and the SCHEMA disagree about that, and only the schema binds
-- the query. `canReparent` in `src/lib/category-tree.ts` enforces one level and
-- `descendantIds` there is `[id, ...children]` on that basis — the right shape
-- for rows already in memory. But `categories.parent_id` is an ordinary
-- self-reference with no depth constraint in either schema, so a three-level
-- chain can be written straight through `CategoryWrites.reparent`, and so can a
-- cycle. A query that assumed one level would quietly answer about PART of the
-- tree: the reader would filter to a parent and see none of the spending two
-- levels down, which is exactly the surprise khipu-private#74 exists to remove one level up.
--
-- ---------------------------------------------------------------------------
-- `union` AND NOT `union all`, AND THAT IS WHAT MAKES A CYCLE TERMINATE.
--
-- Measured, because it is the one property here a reader cannot check by
-- looking. SQLite documents that in a recursive CTE, "if the recursive-select is
-- a UNION (not UNION ALL), then rows that duplicate rows already in the queue or
-- already output are discarded" — so a cycle `A → B → A` re-derives `A`, finds
-- it already output, and the queue empties. Planted two categories pointing at
-- each other: `union` returns two rows in under a millisecond, and `union all`
-- on the same shape produced fifty — which is the `limit 50` the probe wrapped
-- it in, not a fixed point. The same probe against Postgres with `union all` ran
-- until a three-second `statement_timeout` cancelled it.
--
-- A DEPTH COLUMN WOULD DEFEAT IT, WHICH IS WHY THERE IS NOT ONE. The obvious
-- guard is `select … s.depth + 1 … where s.depth < 8`, and it was written first.
-- It does terminate — and it also makes every row DISTINCT, because `(A, 0)` and
-- `(A, 2)` are different rows, so the `union` stops deduplicating and a
-- two-category cycle comes back as nine rows before the bound stops it. Checked
-- against Postgres, where those nine rows are visible in the output. The
-- single-column CTE is both simpler and the only one of the two that is correct.
--
-- ---------------------------------------------------------------------------
-- THE WALK IS USER-SCOPED IN BOTH TERMS, NOT ONLY IN THE ANCHOR. Category ids
-- are UUIDs, so a `parent_id` collision across two users is not a thing that
-- happens — and the predicate is the guard rather than the probability. A join
-- condition is the one place a scoped query leaks while the anchor still looks
-- right, which is the argument `./monthly-spend.sql` makes for its three joins.
--
-- INCLUDES THE ROOT, because every caller wants it to: filtering by a parent
-- means "this and everything beneath" (khipu-private#74), and money filed directly on
-- `Food & drinks` rather than on `Coffee` is spend against that area.
--
-- AN ID NOBODY OWNS RETURNS NOTHING, not a list holding it. The anchor is a
-- SELECT against the table rather than `select @rootId`, so a stale link naming
-- a deleted category matches nothing — which is what it did before this was a
-- walk, and what `subtree.test.ts` asserts.
--
-- ORDERED BY ID, WHICH IS ARBITRARY AND DELIBERATE. The caller turns these into
-- a set, so no order is meaningful; an unordered recursive CTE returns rows in
-- whatever sequence the queue drained, which is not the same sequence on the two
-- servers. `id` is what lets the parity suite compare the two lists directly.
with recursive subtree(id) as (
  select c.id
    from categories c
   where c.user_id = @userId
     and c.id = @rootId
  union
  select c.id
    from categories c
    join subtree s on c.parent_id = s.id
   where c.user_id = @userId
)
select id as "id"
  from subtree
 order by id
