-- Every budget this scope has set, with its category's display name. SQLite.
--
-- JOINED FOR THE NAME, KEYED ON THE ID. A period line matches a budget on the
-- category id, so a renamed category keeps its budget; the name is for the
-- reader. Returning the id alone and looking the name up in the caller would
-- mean shipping the whole category list to a page that wants three columns.
--
-- AN INNER JOIN, DELIBERATELY, WHICH IS THE OPPOSITE CHOICE FROM
-- `./account-totals.sql`. `budgets.category_id` references `categories.id` with
-- `ON DELETE CASCADE`, so a budget whose category is gone is gone too — there
-- is no orphan for a left join to reveal, and a row with a null name would be a
-- budget against nothing, which is not a thing a reader can act on.
--
-- THE JOIN IS USER-SCOPED AS WELL AS THE WHERE CLAUSE. Both tables carry a
-- `user_id` and the foreign key checks neither, so without the second predicate
-- a budget could pick up another user's category name.
select
  b.category_id as "categoryId",
  c.name        as "category",
  b.monthly     as "monthly"
from budgets b
join categories c on c.id = b.category_id and c.user_id = b.user_id
where b.user_id = @userId
order by c.name, b.category_id
