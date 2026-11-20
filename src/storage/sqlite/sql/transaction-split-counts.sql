-- How many parts each split transaction divides into. SQLite.
--
-- ONE ROW PER TRANSACTION THAT HAS BEEN SPLIT, NOT ONE PER TRANSACTION IN THE
-- WHOLE HISTORY. A transaction with no splits has no row here at all, which is
-- what lets the caller build a lookup map and treat an absent key as "not
-- split" rather than as zero parts — `transaction-view-counts.sql`'s own
-- `not exists` draws the identical distinction for the uncategorised count,
-- because a split transaction's own `category_id` is null and the parts carry
-- the categories instead.
--
-- GROUPED BY THE INPUT COLUMN, NOT THE OUTPUT ALIAS. AGENTS.md § Traps →
-- Persistence: "GROUP BY prefers an INPUT column name to an output one, in
-- BOTH dialects." `ts.transaction_id` and the alias `"transactionId"` are
-- spelled differently on purpose, so there is no name for `GROUP BY` to
-- resolve ambiguously between them.
select
  ts.transaction_id as "transactionId",
  count(*) as "parts"
from transaction_splits ts
where ts.user_id = @userId
group by ts.transaction_id
