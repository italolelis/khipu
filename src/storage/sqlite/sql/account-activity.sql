-- Every account this scope owns with its newest transaction's date, and nothing
-- else. SQLite.
--
-- THE FRAME'S READ, AND IT RUNS ON EVERY ROUTE (#113 review). The rail's stale
-- count needs a Source's latest day and the two columns that say which Source
-- an account is (`institution`, `source_key`). `./account-overview.sql` is the
-- page's: five correlated subqueries per account, a count, a newest day, a
-- balance and its date and two import lookups, of which freshness reads one.
-- Paying for the other four before every page render was the cost; this is the
-- one. The account's name rides along for the command palette (#112), which
-- names accounts from the same read rather than paying for a second one.
--
-- A CORRELATED SUBQUERY RATHER THAN A JOIN, as in the overview: a LEFT JOIN
-- from `accounts` to `transactions` fans out one row per transaction before the
-- aggregate, and the account needs one row. Scoped on the user as well as the
-- account, the same belt and braces the overview carries.
select
  a.id                as "id",
  a.name              as "name",
  a.institution       as "institution",
  a.source_key        as "sourceKey",
  (select max(t.date) from transactions t
    where t.account_id = a.id and t.user_id = a.user_id)      as "lastActivity"
from accounts a
where a.user_id = @userId
order by a.name
