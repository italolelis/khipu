-- Specific allocations, named by id. Postgres.
--
-- The SQLite copy carries the shared argument: what this feeds, why there is
-- deliberately no unclaimed test, why the ids are asked for rather than scanned
-- for, and why there are two lists rather than one.
--
-- `= any($2::int[])` IS THE DIFFERENCE THAT MATTERS. `pg` serialises a
-- JavaScript array into a Postgres array literal, so an empty list binds as an
-- empty array and matches nothing — which is exactly what an empty list means,
-- and is the case that made the old generated `IN (?,?,?)` substitute a literal
-- `NULL`. SQLite's driver binds only scalars, so its copy passes JSON text and
-- unnests it with `json_each`; the question is the same and the two drivers are
-- handed what each can carry.
--
-- `::int[]` IS BELT AND BRACES, AND IT WAS TESTED RATHER THAN ASSERTED. The
-- comment here first claimed the cast was load-bearing — that an untyped
-- parameter under `any()` fails with `could not determine data type`. Removing
-- both casts and re-running this query's tests against a real server changed no
-- answer, including for an empty list: `pg` sends the array in text form with no
-- OID and Postgres infers `integer[]` from the column it is compared against.
-- So the cast says out loud what inference would work out, and it stays for that
-- rather than because a test defends it. `int[]` is what `transaction_id` and
-- `allocation_id` are.
--
-- `is_internal` DOES NOT APPEAR HERE, unlike in every sibling query, which is
-- worth saying so that its absence does not read as an omission: this statement
-- selects rows the caller has already named by id and applies no eligibility
-- test at all.
select
  transaction_id as "transactionId",
  allocation_id  as "splitId",
  date           as "date",
  amount         as "amount",
  description    as "description",
  counterparty   as "counterparty"
from transaction_allocations
where user_id = $1
  and ( (allocation_id is null and transaction_id = any($2::int[]))
     or allocation_id = any($3::int[]) )
-- Fully ordered, so the two adapters return the same rows in the same sequence.
-- `coalesce` because NULLs sort LAST here and FIRST on SQLite.
order by date desc, transaction_id desc, coalesce(allocation_id, -1) desc
