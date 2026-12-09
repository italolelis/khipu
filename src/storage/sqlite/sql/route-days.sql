-- What each stored Route delivered to each account, per day (#85). SQLite.
--
-- THE API SIDE OF A COMPARISON: what the API Route stored, read back to be set beside what the
-- bank connection returned. Grouped on the stored `route`, NULL included, exactly as
-- `./route-spans.sql` argues: a NULL is a row from before the column and is resolved in
-- TypeScript to the Source adapter's own Route, which is why `institution` is projected.
--
-- MANUAL ROWS ARE LEFT OUT. EVERY OTHER ROW COUNTS, internal or not: a transfer is a row the bank
-- sent, and netting changes a flag, never the row.
--
-- The account set is bound as JSON, as `./security-moves.sql` argues. `coalesce` in the ORDER BY
-- because NULLs sort first here and last on Postgres.
select
  t.account_id          as "accountId",
  a.institution         as "institution",
  t.route               as "route",
  t.date                as "date",
  count(*)              as "rows",
  sum(t.amount)         as "total",
  -- ADR-0016 condition 3 (#86): the rows an adapter's structure or a Rule flagged internal, the two
  -- flags that depend on the Route's own data. Netting and own-name come after, over any Route's rows.
  coalesce(sum(case when t.is_internal = 1 and t.internal_reason in ('adapter', 'rule') then 1 else 0 end), 0) as "internal"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = @userId
  and t.is_manual = 0
  and t.date >= @from
  and t.date <= @to
  and t.account_id in (select value from json_each(@accountIds))
group by t.account_id, a.institution, t.route, t.date
order by t.account_id, t.date, coalesce(t.route, '')
