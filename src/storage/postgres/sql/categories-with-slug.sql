-- Every category answering to one slug. Postgres.
--
-- The SQLite copy carries the argument: why this returns a list rather than a
-- row, why the same four columns as `./category-nodes.sql`, and why `bucket` is
-- projected even though the only caller must not write it.
--
-- `$1` AND `$2`, AND THE QUOTED ALIAS ON `"parentId"` IS LOAD-BEARING HERE
-- WHERE IT IS MERELY TIDY THERE. Postgres folds an unquoted identifier to lower
-- case, so `as parentId` returns a column called `parentid` and the domain's
-- `parentId` arrives `undefined` — a parent silently lost on every category,
-- which reads as a flat tree rather than as an error. There is no mapping layer
-- to rename it in, by design.
--
-- `coalesce(parent_id, '')` IN THE ORDER BY FOR THE SAME REASON AS THERE, from
-- the other side: NULLs sort LAST here and FIRST on SQLite, so a bare
-- `parent_id` would return the same two rows in the opposite sequence — and a
-- slug shared by a top-level category and a subcategory is precisely the shape
-- this file exists to return.
select
  id                as "id",
  name              as "name",
  bucket            as "bucket",
  parent_id         as "parentId"
from categories
where user_id = $1
  and slug = $2
order by coalesce(parent_id, ''), id
