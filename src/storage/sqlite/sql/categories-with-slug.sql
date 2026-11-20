-- Every category answering to one slug. SQLite.
--
-- A LIST AND NOT A ROW, WHICH IS THE WHOLE POINT OF THE FILE. khipu-private#87 made a name
-- unique among SIBLINGS rather than across the tree, so `Coffee` can be both
-- `Food & drinks › Coffee` and `Office › Coffee` — two rows, one slug, and the
-- database is right to hold both. `upsertCategoryByName` backs the rule dialog
-- and the model's accept path, and a query returning one row would attach a rule
-- to whichever the server happened to hand back first: a decision nobody made,
-- invisible afterwards. AGENTS.md § The discipline that matters most — surface
-- the conflict rather than resolving it silently.
--
-- ORDERED, THOUGH THE CALLER USES THE ORDER ONLY TO BUILD A SENTENCE. Two
-- categories under one slug produce an error naming both paths, and a message
-- that listed them in one sequence on one adapter and another on the other is a
-- message that cannot be asserted.
--
-- `coalesce(parent_id, '')` RATHER THAN A BARE `parent_id`, AND THAT IS THE
-- RECORDED TRAP RATHER THAN TIDINESS. AGENTS.md § Traps → Persistence: "NULLs
-- sort FIRST on SQLite and LAST on Postgres. An `ORDER BY` over a nullable
-- column returns the same rows in a different sequence, which is invisible
-- until something compares two adapters row for row." A slug shared by a
-- top-level category and a subcategory is exactly that shape, and it is the
-- shape this file exists to return.
--
-- THE SAME FOUR COLUMNS AS `./category-nodes.sql`, so the rows satisfy
-- `CategoryNode` and no shape exists for one caller. `bucket` is not read by
-- `upsertCategoryByName` — and that is deliberate rather than waste. The whole
-- argument for create-or-find is that it must NOT touch the bucket of a
-- category it merely found: three earlier call sites conflicted on
-- `(user, slug)` and set `bucket` in the update branch, so naming an existing
-- category rewrote what its whole history counted as, and if it was a PARENT its
-- children kept the old value. The worst of the three wrote a bucket the MODEL
-- had chosen, which AGENTS.md § Non-negotiables forbids outright.
select
  id                as "id",
  name              as "name",
  bucket            as "bucket",
  parent_id         as "parentId"
from categories
where user_id = @userId
  and slug = @slug
order by coalesce(parent_id, ''), id
