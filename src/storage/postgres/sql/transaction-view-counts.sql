-- The three tab counts. Postgres.
--
-- The SQLite copy carries the argument: why this read takes no filter at all,
-- why three subqueries in one statement, why `all` is a real count rather than
-- the length of a window, and why the `uncategorised` predicate has to be the
-- same one the filter uses.
--
-- `$1` THREE TIMES — repeated, where SQLite binds a named parameter once — AND
-- `::int` ON ALL THREE COUNTS. `count(*)` is `bigint` and `pg` returns a
-- `bigint` as a STRING, so without the casts the three tabs render as `"1635"`,
-- `"4"` and `"212"`. They look right, and `counts.all - counts.internal` is
-- `NaN`. `./counts.sql` carries the long version, including why the cast is in
-- the query rather than in a mapper.
--
-- `t.is_internal = false` AND `= true` RATHER THAN `= 0` AND `= 1`: a real
-- `boolean` here against an `integer` there, and the integer form is
-- `operator does not exist: boolean = integer` rather than a wrong answer.
select
  (select count(*)::int from transactions t
    where t.user_id = $1) as "all",
  (select count(*)::int from transactions t
    where t.user_id = $1
      and t.category_id is null
      and t.is_internal = false
      and not exists (
        select 1 from transaction_splits ts
         where ts.transaction_id = t.id and ts.user_id = t.user_id
      )
      and not exists (
        select 1 from accounts peer
         where peer.id = t.transfer_peer_account_id and peer.user_id = t.user_id
           and peer.kind in ('brokerage', 'pension')
      )) as "uncategorised",
  (select count(*)::int from transactions t
    where t.user_id = $1
      and t.is_internal = true) as "internal"
