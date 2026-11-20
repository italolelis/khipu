-- Every category, with the weight of history behind it. SQLite.
--
-- THREE CORRELATED SUBQUERIES PER CATEGORY, WHICH IS THE OPPOSITE CHOICE FROM
-- `./category-nodes.sql`. That one is four columns handed to `findByName` so a
-- hand-typed month can place a name in the tree, and it deliberately has no
-- subqueries. This one backs the settings table and EVERY DELETE AND MERGE
-- PREVIEW, and the counts are what a preview is for: "12 transactions and 4
-- rules move to Fees" is the sentence. AGENTS.md records what their absence
-- cost — deleting a category used to cascade into `rules` and take twelve
-- patterns the reader had approved one decision at a time, with nothing on
-- screen saying so.
--
-- THREE SUBQUERIES AND NOT THREE LEFT JOINS WITH A GROUP BY, and the reason is
-- the budget. `budgets` is one row per category, `rules` and the allocations are
-- many — join all three and the rule count multiplies by the allocation count.
-- `count(distinct …)` would fix that and would then be three distinct passes
-- over a join product to reach three independent scalars. Correlated subqueries
-- over ~40 categories are the honest shape here, and the ORDER BY is what the
-- reader arranged rather than anything the planner chose.
--
-- THE COUNT READS `transaction_allocations`, NOT `transactions`. A category used
-- only as one half of a split still has history, and reading the table would say
-- it had none — so the preview would UNDER-report what a merge moves, which is
-- the direction a destructive warning must not err in. `src/db/allocations.ts`
-- argues why the view exists at all; this is one of the six aggregations it
-- exists for.
--
-- EVERY SUBQUERY IS SCOPED ON `c.user_id` AND NOT ON THE BOUND PARAMETER, which
-- is the same answer and says something the parameter does not: the count
-- belongs to the row it hangs off. A reader checking this file can see that a
-- category cannot pick up another user's rules without reading the WHERE clause
-- forty lines down.
--
-- ORDERED BY `sort_order`, THEN NAME, THEN ID, AND THREE CALLERS DEPEND ON IT.
-- `flatten` in `src/lib/category-tree.ts` pins its contract as "keeps the order
-- they were handed in" and breaks ties on input position; the settings table
-- pages by top-level entry; the budget view sorts within that. `id` is the last
-- key so two rows sharing a name and a position come back in the same sequence
-- from both adapters — the property the parity suite compares row for row.
select
  c.id                                        as "id",
  c.slug                                      as "slug",
  c.name                                      as "name",
  c.bucket                                    as "bucket",
  c.parent_id                                 as "parentId",
  c.sort_order                                as "sortOrder",
  (select count(*) from transaction_allocations t
    where t.user_id = c.user_id and t.category_id = c.id) as "transactions",
  (select count(*) from rules r
    where r.user_id = c.user_id and r.category_id = c.id) as "rules",
  -- A SCALAR SUBQUERY AND THEREFORE NULL FOR A CATEGORY WITH NO BUDGET, which
  -- `isCapped` in `src/lib/budget-limits.ts` tells apart from a budget of zero.
  -- `budgets_user_category` is unique, so this cannot return two rows.
  (select b.monthly from budgets b
    where b.user_id = c.user_id and b.category_id = c.id) as "budget"
from categories c
where c.user_id = @userId
order by c.sort_order, c.name, c.id
