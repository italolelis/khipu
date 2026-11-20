-- Every account a user owns, with its transaction count and signed sum. SQLite.
--
-- A LEFT JOIN, SO AN ACCOUNT WITH NO TRANSACTIONS IS IN THE ANSWER. An inner
-- join hides exactly the row a reader is looking for — the account whose import
-- brought nothing — behind a list that looks complete. `count(t.id)` rather
-- than `count(*)` is what makes that zero instead of one: `count(*)` counts the
-- synthesised all-null row the outer join produces.
--
-- THE TENANCY PREDICATE IS ON BOTH SIDES OF THE JOIN. `transactions.account_id`
-- references an account that already carries a `user_id`, so `t.user_id =
-- a.user_id` cannot currently be false — it is here so that it cannot become
-- false silently. A join condition is the one place a scoped query leaks
-- without the WHERE clause looking wrong.
--
-- COLUMNS ARE ALIASED TO THE DOMAIN'S NAMES, IN QUOTES. The port returns
-- `accountId`, the column is `account_id`, and there is no mapping layer to
-- rename it in — so the rename happens in SQL, where the Postgres copy has to
-- do the same thing and quoting is what stops Postgres folding the alias to
-- lower case.
--
-- `coalesce(sum(...), 0)` BECAUSE `sum` OVER NO ROWS IS NULL, not zero. The
-- domain type says `total: number`, and a null arriving there is a figure
-- missing from a screen rather than an error anybody sees.
select
  a.id                        as "accountId",
  a.name                      as "name",
  a.currency                  as "currency",
  count(t.id)                 as "transactions",
  coalesce(sum(t.amount), 0)  as "total"
from accounts a
left join transactions t
  on t.account_id = a.id
 and t.user_id = a.user_id
where a.user_id = @userId
group by a.id, a.name, a.currency
order by a.name, a.id
