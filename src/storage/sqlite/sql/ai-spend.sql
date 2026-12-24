-- What this scope has spent on model calls, for the AI settings panel. SQLite.
--
-- ONE ROW ALWAYS, THE SAME REASON `./counts.sql` GIVES: two scalar aggregates
-- with no GROUP BY return exactly one row, so a reader who has never called
-- the model gets zero calls and zero cost rather than no row at all.
--
-- `COALESCE(SUM(...), 0)` BECAUSE `SUM` OVER NO ROWS IS NULL, on both dialects.
-- Without it a reader with no calls sees `totalUsd: null`, which prints as
-- "NaN" the moment anything downstream does arithmetic on it — the exact
-- failure AGENTS.md names in as many words: "`NaN`, `undefined` and `Infinity`
-- reaching the screen are bugs."
select
  count(*)                     as "calls",
  coalesce(sum(cost_usd), 0)   as "totalUsd",
  coalesce(sum(cached_tokens), 0)      as "cachedTokens",
  coalesce(sum(cache_write_tokens), 0) as "cacheWriteTokens"
from ai_calls
where user_id = @userId
