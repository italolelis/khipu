-- What each stored Route delivered to each account, per day (#85). Postgres.
--
-- The SQLite twin carries the argument. Dialect differences: `is_manual` is a real boolean (`= 0`
-- would be a hard error), `count(*)` is a bigint that `pg` returns as a string so it is cast, and
-- the account set is a real array. `sum` of a double stays a double.
select
  t.account_id          as "accountId",
  a.institution         as "institution",
  t.route               as "route",
  t.date                as "date",
  count(*)::int         as "rows",
  sum(t.amount)         as "total",
  -- ADR-0016 condition 3 (#86); the SQLite file says which flags and why.
  (count(*) filter (where t.is_internal and t.internal_reason in ('adapter', 'rule')))::int as "internal"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = $1
  and t.is_manual = false
  and t.date >= $3
  and t.date <= $4
  and t.account_id = any($2)
group by t.account_id, a.institution, t.route, t.date
order by t.account_id, t.date, coalesce(t.route, '')
