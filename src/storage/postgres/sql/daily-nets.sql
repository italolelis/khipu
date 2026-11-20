-- Every day a set of accounts moved, summed and counted, oldest first.
-- Postgres.
--
-- The SQLite copy carries the argument for the day grain and for why no
-- `group by` trap applies here.
--
-- `count(*)::int` FOR THE SAME REASON AS EVERY OTHER COUNT IN THIS
-- DIRECTORY. `sum(t.amount)` needs no cast: `amount` is `double precision`,
-- and `sum` over one stays `double precision` — the promotion trap is
-- specific to `count` and to `sum` over an INTEGER column, neither of which
-- this is.
--
-- THE ACCOUNT SET IS A REAL ARRAY, matched with `= any($2)` — see
-- `./security-moves.sql`.
select
  t.date            as "date",
  sum(t.amount)     as "net",
  count(*)::int     as "n"
from transactions t
where t.user_id = $1
  and t.account_id = any($2)
group by t.date
order by t.date asc
