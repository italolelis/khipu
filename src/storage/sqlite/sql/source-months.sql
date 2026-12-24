-- The months each institution has any row in, whatever the rows sum to. SQLite.
--
-- WHY THIS IS ITS OWN READ. "Does this bank reach this month?" was answered from
-- the spend, income and own-transfer reads, which are SUMS: a month holding only a
-- refund filed under a spending Category sums to nothing in all three (it nets
-- below zero in spend, is not a credit in income, and is not an own-name leg), so a
-- bank's last month could vanish from its own history and be reported as a gap in
-- the data. A row's date is evidence the source was there whatever it adds up to.
--
-- EVERY ROW COUNTS, INTERNAL ONES TOO. A transfer between the reader's own accounts
-- is no income or spending, but it is a line the institution exported for that
-- month. Grouping is by expressions rather than a bare column, so neither dialect's
-- alias resolution can pick the wrong one (AGENTS.md § Persistence).
--
-- `through` BOUNDS IT LIKE THE SUMS (#152): the Wrapped cutoff's month is judged on the
-- rows up to the cutoff, or a row imported for a later day would change its coverage.
select
  coalesce(a.institution, 'other') as "institution",
  substr(t.date, 1, 7)             as "month"
from transactions t
join accounts a on a.id = t.account_id and a.user_id = t.user_id
where t.user_id = @userId
  and t.date <= @through
group by coalesce(a.institution, 'other'), substr(t.date, 1, 7)
order by 1, 2
