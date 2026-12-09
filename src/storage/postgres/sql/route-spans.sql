-- What each Route has delivered to each account in a set (#84, ADR-0015). Postgres.
--
-- The SQLite twin carries the argument. Two dialect differences: `is_manual` is a
-- real boolean here (`= 0` would be a hard error), and `count(*)` is a bigint,
-- which `pg` returns as a string, so it is cast. The account set is a real array.
select
  t.account_id          as "accountId",
  a.institution         as "institution",
  t.route               as "route",
  min(t.date)           as "first",
  max(t.date)           as "last",
  min(t.imported_at)    as "arrived",
  count(*)::int         as "rows"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = $1
  and t.is_manual = false
  and t.account_id = any($2)
group by t.account_id, a.institution, t.route
order by t.account_id, coalesce(t.route, '')
