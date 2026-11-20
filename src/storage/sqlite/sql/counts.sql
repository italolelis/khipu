-- Health counters for the status bar, for one user. SQLite.
--
-- FOUR SUBQUERIES IN ONE STATEMENT rather than four statements, because the
-- caller is the status bar and it renders all four or none. Four round trips
-- would be four checkouts from the Postgres pool for the other dialect, on a
-- path that runs on every page.
--
-- NAMED PARAMETERS, WHICH IS THE VISIBLE HALF OF WHY THERE ARE TWO FILES.
-- ADR-0004: "Placeholders differ (`?` versus `$1`), so it is two files per
-- query regardless." Positional `?` here would need the same value bound four
-- times, and a count that drifted from the number of placeholders is a bind
-- error at best and the wrong user's figures at worst. `@userId` binds once.
--
-- EVERY TABLE LISTED HAS A `user_id`, and that is the whole safety argument:
-- these four are named literally, so there is no table name arriving from
-- anywhere that a `WHERE user_id` could fail to apply to. The version of this
-- in `src/db/queries.ts` interpolates the table name and keeps an allow-list
-- for exactly this reason; written out as SQL there is nothing to allow.
select
  (select count(*) from transactions where user_id = @userId) as "transactions",
  (select count(*) from periods      where user_id = @userId) as "periods",
  (select count(*) from accounts     where user_id = @userId) as "accounts",
  (select count(*) from rules        where user_id = @userId) as "rules"
