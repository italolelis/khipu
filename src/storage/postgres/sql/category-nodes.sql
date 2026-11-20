-- Every category this scope owns, flattened. Postgres.
--
-- The SQLite copy carries the argument: four columns and no subqueries, why the
-- rollup needs this at all, and why the ordering is `sort_order` even though
-- the only consumer does not depend on it.
--
-- THE QUOTES ROUND `"parentId"` ARE LOAD-BEARING HERE AND MERELY TIDY THERE.
-- Postgres folds an unquoted identifier to lower case, so `as parentId` would
-- return a column called `parentid` and the domain's `parentId` would arrive
-- `undefined` — a parent silently lost on every category, which reads as a flat
-- tree rather than as an error. There is no mapping layer to rename it in, by
-- design, so the rename happens in SQL and the quoting is what makes it stick.
-- Every aliased column in this directory is quoted for that reason.
select
  id                as "id",
  name              as "name",
  bucket            as "bucket",
  parent_id         as "parentId"
from categories
where user_id = $1
order by sort_order, name, id
