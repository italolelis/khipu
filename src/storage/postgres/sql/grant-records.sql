-- Every grant, with the two facts that live on its employer. Postgres.
--
-- The SQLite copy carries the argument: why the employer's name and leaving date
-- travel with the grant, why the join is inner where `./employer-records.sql`
-- answers zero, why the join is user-scoped as well as the WHERE clause, and why
-- the newest award comes first.
--
-- `$1` AND THE QUOTED ALIASES ARE THE WHOLE DIFFERENCE, AND THERE IS NO CAST.
-- Postgres folds an unquoted identifier to lower case, so `as grantedOn` returns
-- `grantedon` and the domain's `grantedOn` arrives `undefined` — a grant with no
-- award date, which `vestingOf` reads as a schedule that never started. There is
-- nothing to `::int` here: `units`, `strike` and `hurdle` are `double precision`
-- against `real` on SQLite and both drivers return them as numbers, and
-- `cliff_months`, `vesting_months`, `vesting_interval_months` and `created_at`
-- are `integer`, which arrives as a number. Only an aggregate over an integer
-- widens to `bigint`, and this query has no aggregate.
select
  g.id                          as "id",
  g.user_id                     as "userId",
  g.employer_id                 as "employerId",
  e.name                        as "employer",
  e.left_on                     as "leftOn",
  g.kind                        as "kind",
  g.units                       as "units",
  g.granted_on                  as "grantedOn",
  g.currency                    as "currency",
  g.strike                      as "strike",
  g.hurdle                      as "hurdle",
  g.vesting_start               as "vestingStart",
  g.cliff_months                as "cliffMonths",
  g.vesting_months              as "vestingMonths",
  g.vesting_interval_months     as "vestingIntervalMonths",
  g.state                       as "state",
  g.state_reason                as "stateReason",
  g.note                        as "note",
  g.created_at                  as "createdAt"
from grants g
join employers e on e.id = g.employer_id and e.user_id = g.user_id
where g.user_id = $1
order by g.granted_on desc, g.id desc
