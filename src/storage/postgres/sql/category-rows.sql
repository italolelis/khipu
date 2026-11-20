-- Every category, with the weight of history behind it. Postgres.
--
-- The SQLite copy carries the shared argument: why three correlated subqueries
-- rather than three left joins with a group by, why the count reads the
-- allocations view rather than the transactions table, why each subquery is
-- scoped on `c.user_id`, and which three callers depend on the ordering.
--
-- TWO THINGS DIFFER.
--
-- ONE, `$1` FOR `@userId`, repeated rather than named. The placeholder syntax,
-- which is the whole reason ADR-0004 accepts two files per query.
--
-- TWO, `::int` ON BOTH COUNTS. `count(*)` is `bigint` here, and `pg` hands a
-- `bigint` back to JavaScript as a STRING because a 64-bit integer does not fit
-- a double — so without the cast this adapter returns `{ transactions: "12" }`
-- where SQLite returns `{ transactions: 12 }`. The counts are then ADDED UP by
-- `categoryImpact`, which is what makes this one worse than a display bug:
-- `from.reduce((n, c) => n + c.transactions, 0)` over two strings is `"012"`,
-- and a delete preview would say a category had twelve transactions where it has
-- three. `./counts.sql` carries the long version, including why the cast is in
-- the query rather than in a mapper.
--
-- `budget` NEEDS NO CAST. It is `double precision` here against `real` on
-- SQLite, which both drivers return as a number — the property ADR-0004 refused
-- `numeric` money columns to keep, since `pg` returns `numeric` as a string.
-- `sort_order` needs none either: it is `integer`, and `int4` arrives as a
-- number. Only aggregates over integers widen to `bigint`.
--
-- THE ALLOCATIONS COUNT IS AGGREGATED ONCE AND JOINED, NOT A SUBQUERY PER
-- CATEGORY (khipu-private#190). The SQLite copy argues for correlated subqueries, and on
-- SQLite they are right: the view is a co-routine and the claim column is
-- skipped. Here the view derives a claim for every row, and a per-category
-- subquery re-evaluated the whole of it once per category — `loops=55` on a copy
-- of a real database, ~88 ms for a settings table. `allocation_counts` groups
-- the view once; a category with no history left-joins to nothing and
-- `coalesce` makes that a 0, which is what the subquery's `count(*)` said.
-- `MATERIALIZED` is the fence that makes one pass structural: a CTE read once is
-- otherwise inlined, and the planner is free to put it back inside a loop.
-- `monthly-spend-plan.test.ts` pins it. `rules` stays a subquery — a table of a
-- few dozen rows is not the cost, and joining it too would multiply the counts
-- (see the SQLite copy). Group on `(user_id, category_id)` and join on both so
-- the scoping the subqueries carried is not lost.
with allocation_counts as materialized (
  select user_id, category_id, count(*)::int as n
  from transaction_allocations
  where user_id = $1
  group by user_id, category_id
)
select
  c.id                                        as "id",
  c.slug                                      as "slug",
  c.name                                      as "name",
  c.bucket                                    as "bucket",
  c.parent_id                                 as "parentId",
  c.sort_order                                as "sortOrder",
  coalesce(ac.n, 0)                           as "transactions",
  (select count(*)::int from rules r
    where r.user_id = c.user_id and r.category_id = c.id) as "rules",
  -- Null for a category with no budget, which `isCapped` in
  -- `src/lib/budget-limits.ts` tells apart from a budget of zero.
  (select b.monthly from budgets b
    where b.user_id = c.user_id and b.category_id = c.id) as "budget"
from categories c
left join allocation_counts ac
  on ac.user_id = c.user_id and ac.category_id = c.id
where c.user_id = $1
order by c.sort_order, c.name, c.id
