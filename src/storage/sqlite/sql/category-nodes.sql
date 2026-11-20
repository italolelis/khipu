-- Every category this scope owns, flattened. SQLite.
--
-- FOUR COLUMNS AND NO SUBQUERIES, rather than the shape the settings table
-- wants. That one runs three correlated counts per category to weigh its
-- history, which is a different question; this is only ever handed to
-- `findByName`, which needs exactly enough of a row to satisfy `Nestable`.
--
-- WHY THE ROLLUP NEEDS IT AT ALL. `period_lines` stores a category as free text
-- and HAS NO ID COLUMN — not an oversight, and not something to migrate.
-- Somebody sat with a paper statement and typed "Coffee" months before a
-- category called Coffee existed, so there never was an id to store. The name
-- is the only join available, so the name is the join, and it is done in
-- TypeScript because it slugs and compares rather than matching bytes.
--
-- ORDERED, THOUGH `findByName` DOES NOT CARE. An ambiguous name — two
-- categories answering to one — must resolve to NOTHING rather than to whichever
-- row came back first, and it does. But a caller that ever did depend on the
-- order should get the same order from both adapters, and `sort_order` is the
-- one the reader arranged.
select
  id                as "id",
  name              as "name",
  bucket            as "bucket",
  parent_id         as "parentId"
from categories
where user_id = @userId
order by sort_order, name, id
