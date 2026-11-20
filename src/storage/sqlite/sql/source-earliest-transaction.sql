-- How far back one source's history reaches for a user, or null. SQLite.
--
-- WHAT IT IS FOR. Telling the reader that a file reaches further back than
-- anything already stored, which is the one case where a partial export is
-- unambiguously good news — and worth saying, because every other thing a
-- partial export does is quietly bad.
--
-- `min` OVER NO ROWS IS NULL, AND THE NULL MEANS "THIS SOURCE HAS IMPORTED
-- NOTHING" rather than "the date is unknown. There is deliberately no
-- `coalesce`: any date this query invented would make every subsequent import
-- look like it extended the history, which is the direction that reads as
-- reassurance.
--
-- ONE ROW ALWAYS, BECAUSE AN AGGREGATE WITH NO `GROUP BY` RETURNS ONE ROW even
-- over no input. That is what lets the adapter read `.d` off it without
-- checking whether a row came back.
--
-- Joined on `source_key` with the tenancy predicate on both sides, and the
-- `LIKE` pattern bound rather than concatenated — `source-holdings.sql` carries
-- all three arguments.
select min(t.date) as "d"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = @userId
  and a.source_key like @prefix
