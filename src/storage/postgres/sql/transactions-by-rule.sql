-- How many transactions one rule is currently the reason for. Postgres.
--
-- The SQLite copy carries the argument: why the figure is read before the write,
-- why it counts `rule_id` rather than `category_id`, and why it is a count
-- rather than an `exists`.
--
-- `::int`, AND THIS IS THE FIGURE THAT WOULD HAVE SHOWN THE DEFECT MOST PLAINLY.
-- `count(*)` is `bigint` and `pg` returns a `bigint` as a STRING, so without the
-- cast `ruleImpact` hands the dialog `transactions: "3"` — which renders as "3"
-- and is wrong the moment anything compares it to a number. `n > 0` on the string
-- `"0"` is false, which happens to be right; `n > 0` on `"10"` compared against
-- a numeric threshold is where it stops being. `./counts.sql` has the long
-- version, including why the cast is in the query and not in a mapper.
select count(*)::int as "transactions"
  from transactions t
 where t.user_id = $1
   and t.rule_id = $2
