-- Every grant, with the two facts that live on its employer. SQLite.
--
-- `employer` AND `leftOn` ARE JOINED IN RATHER THAN LEFT TO THE CALLER. Every
-- surface that shows a grant shows whose it is, so a read model that made the
-- caller join would have two shapes.
--
-- AND `leftOn` IS THE ONE THAT MATTERS, because without it every figure for a
-- former employer is wrong in the optimistic direction. `vestingOf` in
-- `src/lib/equity.ts` is pure and takes a grant, so the leaving date has to
-- travel WITH the grant — while it is stored once, on the company, which is the
-- only place it can be true: you leave a company once, and four grants under one
-- employer stop on the same day. Found in testing: a 48-month grant from a
-- company since acquired reported 42 months of vesting, so a half-vested award
-- read as nearly whole and every euro derived from it was most of a multiple too
-- big.
--
-- AN INNER JOIN, WHICH IS THE OPPOSITE CHOICE FROM `./account-totals.sql` AND
-- FROM `./employer-records.sql`. `grants.employer_id` is `NOT NULL` and
-- references `employers.id` with `ON DELETE CASCADE`, so a grant with no
-- employer cannot exist: there is no orphan for an outer join to reveal, and a
-- row with a null employer name would be a grant belonging to nothing, which is
-- not a thing a reader can act on.
--
-- THE JOIN IS USER-SCOPED AS WELL AS THE WHERE CLAUSE. Both tables carry a
-- `user_id` and the foreign key checks neither, so without the second predicate
-- a grant could pick up another user's company name and leaving date — and the
-- leaving date decides what has vested.
--
-- NEWEST AWARD FIRST BECAUSE THE RECENT ONE IS THE LIVE QUESTION. A reader
-- arriving here is usually asking about the grant they were just given, not the
-- one from the job before last; the older ones are the history, which reads
-- downwards. `id` breaks the tie, so two awards dated the same day come back in
-- the same order from both adapters.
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
where g.user_id = @userId
order by g.granted_on desc, g.id desc
