-- Every budget this scope has set, with its category's display name. Postgres.
--
-- The SQLite copy carries the argument: why the name is joined rather than
-- looked up, why the join is inner where `./account-totals.sql` is outer, and
-- why the tenancy predicate is on the join as well as the WHERE clause.
--
-- `$1` AND THE QUOTED ALIASES ARE THE WHOLE DIFFERENCE. `monthly` is
-- `double precision` here against `real` on SQLite, which both drivers return
-- as a number — the property ADR-0004 refused `numeric` money columns to keep,
-- since `pg` returns `numeric` as a string.
select
  b.category_id as "categoryId",
  c.name        as "category",
  b.monthly     as "monthly"
from budgets b
join categories c on c.id = b.category_id and c.user_id = b.user_id
where b.user_id = $1
order by c.name, b.category_id
