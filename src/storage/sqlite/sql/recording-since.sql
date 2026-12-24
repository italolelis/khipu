-- When each account's rows, per stored Route, first carried a country and first carried
-- what a foreign payment charged (Wrapped's travel card, review of #157). SQLite.
--
-- OVER ALL HISTORY, NOT THE WINDOW: a Source that recorded a country in the year before is
-- recording when the year opens, and one whose first country is mid-year was not. Grouped on
-- the stored `route`, NULL included, and `institution` projected so a NULL can be resolved in
-- TypeScript, as `./route-days.sql` argues. Manual rows are left out: they came by no Route.
--
-- The account set is bound as JSON. `coalesce` in the ORDER BY because NULLs sort first here
-- and last on Postgres.
select
  t.account_id                                                        as "accountId",
  a.institution                                                       as "institution",
  t.route                                                             as "route",
  min(case when t.country is not null then t.date end)                as "country",
  min(case when t.original_currency is not null then t.date end)      as "originalAmount"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = @userId
  and t.is_manual = 0
  and t.account_id in (select value from json_each(@accountIds))
group by t.account_id, a.institution, t.route
order by t.account_id, coalesce(t.route, '')
