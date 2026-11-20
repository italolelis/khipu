-- Every employer, with how many grants sit under it. SQLite.
--
-- COUNTED IN SQL RATHER THAN BY THE LENGTH OF A FILTERED LIST, because the two
-- callers want different things: the picker wants the names and the removal
-- sentence wants the count, and reading every grant to produce a number is work
-- that grows with a reader's career for no reason.
--
-- A CORRELATED SUBQUERY RATHER THAN A LEFT JOIN WITH A GROUP BY, which is the
-- opposite call from `./account-totals.sql` and the reason is the column list.
-- That read has three columns; this one projects fifteen, five of which are the
-- share-price group that has to travel together. Grouping by fifteen columns to
-- reach one scalar is a clause nobody can check, and `count(*)` over a join
-- product would have to become `count(distinct g.id)` the moment a second
-- one-to-many is ever joined here.
--
-- IT STILL ANSWERS ZERO RATHER THAN NOTHING, which is the property the left join
-- in `./account-totals.sql` exists for and is what a subquery gives for free. A
-- company recorded and not yet granted from is exactly the row a reader who has
-- just added their employer is looking for, and an inner join would hide it
-- behind a list that looked complete.
--
-- EVERY COLUMN IS PROJECTED EXPLICITLY AND NOT `e.*`, because the port's row is
-- these fifteen and `select *` would hand the domain whatever the schema grows
-- next — which typechecks, since the extra field is simply unread, and means the
-- next reader cannot tell from this file what `StoredEmployer` is.
--
-- ORDERED BY NAME, THEN ID. The picker draws them in this order and a reader
-- arranged nothing, so name is the only defensible key; `id` breaks the tie so
-- two companies of one name — which the unique index forbids, per user — cannot
-- come back in different sequences from the two adapters if it ever stops
-- forbidding them.
--
-- `e."where"` IS QUOTED BECAUSE THE COLUMN IS NAMED AFTER A KEYWORD, and SQLite
-- refuses the unquoted form outright: `select e.where` is `near "where": syntax
-- error`, checked rather than assumed. Postgres happens to accept it after a
-- qualifier and is written the same way here, because a column whose name has to
-- be quoted in one dialect should look the same in both — the alternative is a
-- reader concluding the quoting is decoration.
--
-- `watch_news` IS AN INTEGER HERE AND A REAL `boolean` ON POSTGRES, so this
-- projects the column and `../reporting.ts` widens it. Every write on this
-- adapter already does the same thing one level down, inside Drizzle's
-- `integer(…, { mode: "boolean" })`; there is no expression in SQLite SQL that
-- would produce a boolean, so the coercion has to happen on exactly one side and
-- this is the side that cannot express one.
select
  e.id                    as "id",
  e.user_id               as "userId",
  e.name                  as "name",
  e."where"               as "where",
  e.share_price           as "sharePrice",
  e.valuation             as "valuation",
  e.fully_diluted_shares  as "fullyDilutedShares",
  e.price_currency        as "priceCurrency",
  e.price_on              as "priceOn",
  e.price_source          as "priceSource",
  e.left_on               as "leftOn",
  e.website               as "website",
  e.watch_news            as "watchNews",
  e.news_checked_at       as "newsCheckedAt",
  e.note                  as "note",
  e.created_at            as "createdAt",
  (select count(*) from grants g
    where g.user_id = e.user_id and g.employer_id = e.id) as "grants"
from employers e
where e.user_id = @userId
order by e.name, e.id
