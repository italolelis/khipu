-- Every account a user owns, with its transaction count and signed sum. Postgres.
--
-- The SQLite copy carries the argument for the LEFT JOIN, for `count(t.id)`
-- rather than `count(*)`, for the tenancy predicate on the join, and for the
-- quoted aliases. All four hold identically here and are not restated.
--
-- THREE THINGS DIFFER, AND NONE OF THEM IS A TRANSLITERATION.
--
-- ONE, `$1` for `@userId`. The placeholder syntax, which is the whole reason
-- ADR-0004 accepts two files per query.
--
-- TWO, `count(t.id)::int`. `count` is `bigint` and `pg` returns a `bigint` as a
-- STRING; `./counts.sql` carries the long version of why that cast is in the
-- query and not in a mapper.
--
-- THREE, THE `GROUP BY` IS REQUIRED HERE AND MERELY ADVISABLE THERE. SQLite
-- permits a bare column in the select list that is not grouped and picks an
-- arbitrary row for it; Postgres rejects the statement. Both copies therefore
-- group by all three, which is the shape Postgres forces and the shape SQLite
-- should have had — the related divergence recorded in AGENTS.md, that SQLite
-- resolves a bare column in `HAVING` to the source column rather than the
-- SELECT alias, is the same permissiveness one clause further on and is what
-- khipu-private#143 has to re-derive rather than copy.
--
-- `sum` OVER `double precision` RETURNS `double precision`, which `pg` parses
-- as a number. It is `numeric` only for `numeric` and integer inputs, and
-- ADR-0004's refusal to make money `numeric` is what keeps this a number on
-- both adapters.
select
  a.id                        as "accountId",
  a.name                      as "name",
  a.currency                  as "currency",
  count(t.id)::int            as "transactions",
  coalesce(sum(t.amount), 0)  as "total"
from accounts a
left join transactions t
  on t.account_id = a.id
 and t.user_id = a.user_id
where a.user_id = $1
group by a.id, a.name, a.currency
order by a.name, a.id
