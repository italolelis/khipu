-- What each UNCONFIRMED MODEL Rule has filed, per currency. Postgres. khipu-private#418.
--
-- The SQLite copy carries the argument (attribution by `rule_id`, one row per
-- currency, a Rule with no filings has no row).
--
-- `not r.confirmed`, because the column is a real boolean here; and `::int` on the
-- count, because `count(*)` is a bigint and `pg` returns a bigint as a string.
select
  t.rule_id as "ruleId",
  t.currency as "currency",
  count(*)::int as "count",
  sum(t.amount) as "total"
from transactions t
join rules r on r.id = t.rule_id and r.user_id = t.user_id
where t.user_id = $1
  and r.author = 'model'
  and not r.confirmed
group by t.rule_id, t.currency
order by t.rule_id, t.currency
