-- How many Statements this scope has imported, ever, and when the newest one
-- landed. SQLite.
--
-- `file_name IS NOT NULL` IS WHAT MAKES THIS A COUNT OF STATEMENTS AND NOT OF
-- RUNS. `imports` holds one row per run and an API sync writes one too, with no
-- file name — `src/lib/imports.ts` argues why counting those would put a
-- connected source's overnight sync behind a word `GLOSSARY.md` reserves for a
-- file the reader exported themselves.
--
-- ONE ROW ALWAYS, BECAUSE BOTH AGGREGATES HAVE NO `GROUP BY`. A user who has
-- never imported a Statement gets `0` and `NULL` rather than no row — the
-- `0` is the honest mark for "none yet", not a withheld figure.
select
  count(*)     as "statements",
  max(ran_at)  as "lastStatement"
from imports
where user_id = @userId
  and file_name is not null
