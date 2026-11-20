-- Every instrument a user has TRADED, held or not, with a usable name. SQLite.
--
-- EASY TO FORGET, AND THE VALUE CURVE IS WRONG WITHOUT IT: a position bought in
-- 2021 and sold in 2024 contributed real value for three years, and omitting it
-- makes the portfolio look smaller than it was for exactly that window. A
-- closed position has no holding row, so it can only come from the trade
-- history — which is why this read exists beside `holdings.list()` rather than
-- instead of it.
--
-- `coalesce(max(t.counterparty), t.security_id)` IS THE BEST NAME AVAILABLE AND
-- SAYS SO. A transaction row carries no instrument name, only whatever the
-- statement printed as a counterparty, so this takes that where there is one
-- and falls back to the identifier where there is not. Falling back to the
-- identifier is honest: it is what the row actually says. `max` over a text
-- column is an arbitrary-but-deterministic choice among the labels one
-- instrument has been printed under, which is the same class of answer as
-- "whichever name the last file used" and is no worse than it.
--
-- `max` SKIPS NULLS, which is why the `coalesce` is OUTSIDE it rather than in.
-- `max(coalesce(t.counterparty, t.security_id))` would let a single row with no
-- counterparty win the comparison against a real name whenever the identifier
-- sorted higher — an instrument named `IE00B4L5Y983` while a perfectly good
-- label sat in the same group.
--
-- GROUPED ON `t.security_id`, THE INPUT COLUMN NAME, AND THE ALIAS IS `id` —
-- a third spelling, so there is nothing for `GROUP BY` to bind wrongly.
-- AGENTS.md § Traps → Persistence records that the trap is silent on SQLite,
-- which is why the safe shape is written here and not only in the Postgres
-- copy.
--
-- NO `ORDER BY`. The caller upserts each row into `securities` and the sequence
-- cannot matter; a clause here would look like a guarantee somebody could
-- depend on.
select
  t.security_id                                  as "id",
  coalesce(max(t.counterparty), t.security_id)   as "name"
from transactions t
where t.user_id = @userId
  and t.security_id is not null
  and t.quantity is not null
group by t.security_id
