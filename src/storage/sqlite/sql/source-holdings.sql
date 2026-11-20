-- Every position a user holds in the accounts belonging to one source. SQLite.
--
-- WHAT IT IS FOR. `planImport` shows the reader what an import would do to
-- their depot, and the share count is the part people actually need to see:
-- holdings are replaced wholesale per source, so an import can silently halve
-- a position, and a correct price times a wrong quantity looks entirely
-- plausible on screen.
--
-- JOINED ON `source_key`, NEVER MATCHED ON AN ACCOUNT-ID PREFIX. The id is a
-- surrogate UUID; `accounts.source_key` is `${sourceId}-${externalId}` and is
-- what identifies a source's accounts. The prefix match this replaced was not a
-- user boundary at all — the delete that used one removed ANOTHER user's
-- positions for the same source, with no error and nothing on screen to show
-- it.
--
-- THE TENANCY PREDICATE IS ON BOTH SIDES OF THE JOIN, for the reason
-- `account-totals.sql` gives: a join condition is the one place a scoped query
-- leaks without the WHERE clause looking wrong.
--
-- THE `LIKE` PATTERN IS BOUND, NOT CONCATENATED. It is built by the adapter as
-- `${sourceId}-%` — a source id comes from the adapter registry rather than
-- from a reader, but a pattern assembled into query text is a pattern somebody
-- eventually assembles from a form.
--
-- NO `ORDER BY`, AND THAT IS THE CONTRACT. The caller keys these into a map on
-- ISIN-or-name and compares two maps; a sequence would look like a guarantee
-- and there is nothing here to break the tie on that is not null on some rows.
-- AGENTS.md: NULLs sort FIRST on SQLite and LAST on Postgres, so an `ORDER BY`
-- over `isin` or `shares` would return the same rows in a different sequence on
-- the two adapters — invisible until something compared them row for row.
select
  h.name    as "name",
  h.isin    as "isin",
  h.shares  as "shares"
from holdings h
join accounts a
  on a.id = h.account_id
 and a.user_id = h.user_id
where h.user_id = @userId
  and a.source_key like @prefix
