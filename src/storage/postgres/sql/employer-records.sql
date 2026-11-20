-- Every employer, with how many grants sit under it. Postgres.
--
-- The SQLite copy carries the argument: why the count is in SQL rather than the
-- length of a filtered list, why a correlated subquery rather than a left join
-- with a group by over fifteen columns, why every column is projected
-- explicitly, and why the ordering ends in `id`.
--
-- THREE THINGS DIFFER.
--
-- ONE, `$1` FOR `@userId`, repeated.
--
-- TWO, `::int` ON THE GRANT COUNT. `count(*)` is `bigint` here and `pg` returns
-- a `bigint` as a STRING, so without the cast `employerRemoval` builds the
-- sentence "removing Acme takes 3 grants with it" from the string `"3"` — which
-- reads correctly and then fails the moment anything adds it up.
-- `./counts.sql` has the long version.
--
-- THREE, `watch_news` IS A REAL `boolean` AND IS RETURNED UNTOUCHED. On SQLite
-- it is an `integer` that `../reporting.ts` widens, which is the reverse of every
-- count in this directory: there, the cast is here and the other side needs
-- none. `store-parity.test.ts` asserts the runtime type on whichever adapter is
-- configured rather than trusting either file.
--
-- EVERY ALIAS IS QUOTED, WHICH IS LOAD-BEARING FOR THE ELEVEN CAMEL-CASE ONES.
-- Postgres folds an unquoted identifier to lower case, so `as sharePrice` returns
-- `shareprice` and the domain's `sharePrice` arrives `undefined` — a share price
-- silently absent on every employer, which reads as "no price on file" rather
-- than as an error and takes every Scenario figure on the screen with it. There
-- is no mapping layer to rename it in, by design. `e."where"` is quoted for the
-- other reason: it is a column named after a keyword.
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
  (select count(*)::int from grants g
    where g.user_id = e.user_id and g.employer_id = e.id) as "grants"
from employers e
where e.user_id = $1
order by e.name, e.id
