-- What this scope has spent on model calls, for the AI settings panel. Postgres.
--
-- `count(*)::int` FOR THE REASON EVERY COUNT IN THIS DIRECTORY CARRIES IT:
-- `count(*)` is `bigint`, and `pg` hands a `bigint` back to JavaScript as a
-- STRING — so without the cast this adapter would answer `{ calls: "0" }`
-- where SQLite answers `{ calls: 0 }`. `cost_usd` needs no such cast: it is
-- `double precision`, which arrives as a number on both drivers, the same as
-- every other money figure ADR-0004 kept off `numeric`.
--
-- `coalesce(sum(cost_usd), 0)` for the same reason as the SQLite copy: `sum`
-- over no rows is `NULL` on both dialects, and a reader with no calls must get
-- a zero rather than a null that turns into `NaN` downstream.
select
  count(*)::int                as "calls",
  coalesce(sum(cost_usd), 0)   as "totalUsd",
  -- `sum` over an integer is `bigint`, which `pg` returns as a string: cast here.
  coalesce(sum(cached_tokens), 0)::int      as "cachedTokens",
  coalesce(sum(cache_write_tokens), 0)::int as "cacheWriteTokens"
from ai_calls
where user_id = $1
