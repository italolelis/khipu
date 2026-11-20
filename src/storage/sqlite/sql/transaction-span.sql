-- The window this scope's whole transaction history covers. SQLite.
--
-- WHY THE HERO NEEDS THIS AND A BARE COUNT DOES NOT ANSWER IT. AGENTS.md's own
-- words for this page: "10,000" is not a fact about anything until it is said
-- to be a month or a decade. This is the read that names the window.
--
-- MIN/MAX OVER ONE INDEXED COLUMN, NOT TWO `ORDER BY ... LIMIT 1` READS.
-- `tx_date` covers the sort `transaction-page.sql` already relies on, so both
-- bounds come off one pass rather than two round trips.
--
-- BOTH NULL TOGETHER, FOR A SCOPE WITH NOTHING IMPORTED. `min`/`max` over zero
-- matching rows return NULL on both dialects, and there is always exactly one
-- row from this statement — a scalar aggregate with no GROUP BY never returns
-- an empty result set — so "nothing here" reads as `{ first: null, last: null }`
-- rather than as a missing row the caller has to guard against separately.
select
  min(t.date) as "first",
  max(t.date) as "last"
from transactions t
where t.user_id = @userId
