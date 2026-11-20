-- This category and everything filed under it. Postgres.
--
-- The SQLite copy carries the shared argument: why the tree is walked at all
-- when categories nest one level deep, why `union` rather than `union all`, why
-- there is no depth column, why both terms are user-scoped, why the root is
-- included, and why the result is ordered by id.
--
-- ---------------------------------------------------------------------------
-- DERIVED, NOT TRANSLITERATED, AND THESE ARE THE THREE THINGS THAT CAME OUT OF
-- RUNNING IT.
--
-- ONE, `$1` AND `$2`, with `$1` repeated in both terms of the union. Postgres
-- will repeat a numbered placeholder; SQLite needs a named parameter to bind one
-- value once, which is the difference ADR-0004 accepts two files per query for.
--
-- TWO, THE RECURSIVE TERM'S JOIN IS UNRESTRICTED BY DEPTH AND POSTGRES ACCEPTS
-- IT. Postgres 14 added `CYCLE id SET is_cycle USING path` for exactly this
-- problem and it was rejected: SQLite has no counterpart, so using it would put
-- the cycle protection on one adapter and not the other — a behavioural
-- divergence the schema-parity test cannot see and CI cannot run, which is the
-- shape ADR-0004 refuses job claiming for. `union` is documented in both
-- dialects to discard a row already produced, and both were run against a
-- planted cycle to confirm it.
--
-- THREE, THE ANCHOR NEEDS NO TYPE ANNOTATION AND THE TRANSACTION QUERIES DO.
-- `c.id = $2` fixes `$2` as `text` from the column it is compared against, so
-- this file needs no `::text`. `./transaction-matches.sql` does, because it asks
-- `$4::text is null` — a bare parameter compared to NULL is
-- `could not determine data type of parameter $4`, checked rather than assumed.
-- The difference is worth stating here because the two files look alike and only
-- one of them has the cast.
--
-- ---------------------------------------------------------------------------
-- AND ONE THING THAT LOOKED LIKE A DIFFERENCE AND IS NOT: the column list on
-- `subtree(id)`. Postgres requires the count to match the anchor's projection
-- and so does SQLite, and neither infers a name from the anchor's alias. It is
-- written out in both for that reason rather than as a dialect accommodation.
with recursive subtree(id) as (
  select c.id
    from categories c
   where c.user_id = $1
     and c.id = $2
  union
  select c.id
    from categories c
    join subtree s on c.parent_id = s.id
   where c.user_id = $1
)
select id as "id"
  from subtree
 order by id
