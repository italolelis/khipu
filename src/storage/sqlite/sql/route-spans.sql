-- What each Route has delivered to each account in a set (#84, ADR-0015). SQLite.
--
-- THE DAYS A ROUTE OWNS ARE A PROJECTION OF ITS ROWS, so they are read here and
-- never stored: first and last day, when the Route's first row arrived (which
-- one was there first decides a day both claim), and how many rows.
-- `lib/sources/spans.ts` turns these into spans.
--
-- GROUPED ON THE STORED `route`, NULL INCLUDED. A NULL is a row from before the
-- column; it is resolved in TypeScript to the Source adapter's own Route, which
-- is why `institution` is projected (grouped on too, but one account has one).
--
-- MANUAL ROWS ARE LEFT OUT: typed by hand, they came by no Route and own no day.
--
-- The account set is bound as JSON, as `./security-moves.sql` argues.
-- `coalesce` in the ORDER BY because NULLs sort first here and last on Postgres.
select
  t.account_id          as "accountId",
  a.institution         as "institution",
  t.route               as "route",
  min(t.date)           as "first",
  max(t.date)           as "last",
  min(t.imported_at)    as "arrived",
  count(*)              as "rows"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = @userId
  and t.is_manual = 0
  and t.account_id in (select value from json_each(@accountIds))
group by t.account_id, a.institution, t.route
order by t.account_id, coalesce(t.route, '')
