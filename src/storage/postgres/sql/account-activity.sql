-- Every account this scope owns with its newest transaction's date, and nothing
-- else. Postgres.
--
-- The SQLite copy carries the argument: this is the frame's read, which runs on
-- every route, so it is the one subquery freshness needs and not the five
-- `./account-overview.sql` computes. `max(date)` is a text column here as there,
-- so the result is the same `YYYY-MM-DD` string with no cast. The `order by`
-- repeats the overview's, so the two adapters return the same sequence.
select
  a.id                as "id",
  a.name              as "name",
  a.institution       as "institution",
  a.source_key        as "sourceKey",
  (select max(t.date) from transactions t
    where t.account_id = a.id and t.user_id = a.user_id)      as "lastActivity"
from accounts a
where a.user_id = $1
order by a.name
