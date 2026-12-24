-- When each account's rows, per stored Route, first carried a country and first carried
-- what a foreign payment charged. Postgres.
--
-- The SQLite twin carries the argument. Dialect differences: `is_manual` is a real boolean
-- (`= 0` would be a hard error) and the account set is a real array. `min` of a text date is
-- the stored text.
select
  t.account_id                                                        as "accountId",
  a.institution                                                       as "institution",
  t.route                                                             as "route",
  min(t.date) filter (where t.country is not null)                    as "country",
  min(t.date) filter (where t.original_currency is not null)          as "originalAmount"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = $1
  and t.is_manual = false
  and t.account_id = any($2)
group by t.account_id, a.institution, t.route
order by t.account_id, coalesce(t.route, '')
