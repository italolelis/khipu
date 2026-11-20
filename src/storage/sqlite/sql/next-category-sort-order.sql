-- What `sort_order` a newly created category should take. SQLite.
--
-- `max + 1`, AND THE `coalesce` IS WHAT MAKES THE FIRST CATEGORY LAND AT 1.
-- `max()` over no rows is NULL in both dialects, so without it the very first
-- category a reader creates gets `NULL + 1` — which is NULL, and `sort_order`
-- is `NOT NULL`. The insert fails on the constraint, on the first category of a
-- fresh installation, which is the one path an onboarding test would be least
-- likely to reach.
--
-- ONE READ FOR TWO CALLERS, which is why this is a query rather than a `max`
-- over a list the caller already has. `createCategory` holds the whole category
-- list because it checked for a name clash; `upsertCategoryByName` deliberately
-- does not — its shape on the rule-dialog path is an index lookup on
-- `(user_id, slug)` and nothing more. Deriving it in one place and reading it in
-- the other is two answers to where a new category lands.
--
-- IT IS NOT A RESERVATION, and that is exactly as true of the statement it
-- replaced. Two concurrent creates read the same maximum and land at the same
-- position; `sort_order` has no uniqueness constraint behind it, so that is a
-- tie broken by name rather than a lost row, and `reorder` is what fixes it.
select coalesce(max(sort_order), 0) + 1 as "next"
  from categories
 where user_id = @userId
