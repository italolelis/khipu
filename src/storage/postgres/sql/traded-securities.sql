-- Every instrument a user has TRADED, held or not, with a usable name. Postgres.
--
-- The SQLite copy carries the arguments: why closed positions have to come from
-- the trade history, why the name falls back to the identifier, and why the
-- `coalesce` is outside the `max` rather than inside it.
--
-- `t.security_id` IS IN THE SELECT LIST TWICE AND IS GROUPED, WHICH IS WHAT
-- LETS THIS STATEMENT RUN HERE AT ALL. Postgres permits a grouped column
-- anywhere in the select list, including inside the `coalesce`, and rejects any
-- column that is neither grouped nor aggregated — SQLite would have accepted a
-- bare ungrouped one and picked an arbitrary row. Both copies therefore group
-- by the column, which is the shape Postgres forces and the shape SQLite should
-- have had.
--
-- NO CAST. Nothing is counted and the only aggregate is `max` over `text`,
-- which is `text`; the `bigint`-as-a-string trap `./counts.sql` records reaches
-- `count` and sums over integers, and this query has neither.
select
  t.security_id                                  as "id",
  coalesce(max(t.counterparty), t.security_id)   as "name"
from transactions t
where t.user_id = $1
  and t.security_id is not null
  and t.quantity is not null
group by t.security_id
