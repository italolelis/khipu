-- Specific allocations, named by id. SQLite.
--
-- WHAT THIS FEEDS: the list of proposals a reader has already refused, so the
-- screen can offer them back. A dismissal the reader cannot find is a decision
-- they cannot change — hiding the charge and hiding the fact that it was hidden
-- are different things, and only the first one was asked for.
--
-- NO UNCLAIMED TEST, WHICH IS THE ONE THING THIS DOES NOT SHARE WITH
-- `./unclaimed-allocations.sql`. A charge the reader dismissed for one property
-- and then recorded as a cost of ANOTHER has been claimed, and it still has to
-- appear in the first property's list of refusals. Filtering here would make a
-- decision vanish at the moment it became interesting.
--
-- ASKED FOR BY ID RATHER THAN SCANNED AND FILTERED. The first version of the
-- caller read every allocation in the view — twelve and a half thousand rows on
-- the real database — and then kept the handful whose keys it already knew,
-- which is the mistake AGENTS.md spends a section on: the query has to be sized
-- by what is wanted, not by what exists. The ids are in hand before this runs.
--
-- TWO LISTS, BECAUSE A KEY NAMES ONE OR THE OTHER. `tx:<id>` is a whole
-- transaction and matches only where `allocation_id is null`; `split:<id>` is
-- one part of one and matches on the allocation. The same integer in both lists
-- would be two different questions, which is why this is not one list.
--
-- `json_each` RATHER THAN A GENERATED RUN OF PLACEHOLDERS, and that is what
-- makes this a FILE at all. The caller used to build `IN (?,?,?)` by counting
-- the ids, which cannot live in a `.sql` file — and `IN ()` is a syntax error,
-- so the old code substituted the literal `NULL` whenever a list was empty,
-- which is almost always: a reader who has only dismissed whole transactions
-- has no split ids. A bound JSON array is empty without being absent, so there
-- is no special case to get wrong. `json_each` is in SQLite's core build, so
-- there is no extension to load.
--
-- THE IDS ARE BOUND AS JSON TEXT AND THE POSTGRES COPY BINDS A REAL ARRAY.
-- That is a difference in the two DRIVERS rather than in the question: `pg`
-- serialises a JavaScript array into a Postgres array literal and
-- `better-sqlite3` binds only scalars. Each adapter hands its own driver what
-- that driver can carry, which is the same latitude the placeholder syntax
-- already takes.
select
  transaction_id as "transactionId",
  allocation_id  as "splitId",
  date           as "date",
  amount         as "amount",
  description    as "description",
  counterparty   as "counterparty"
from transaction_allocations
where user_id = @userId
  and ( (allocation_id is null
         and transaction_id in (select value from json_each(@transactionIds)))
     or allocation_id in (select value from json_each(@splitIds)) )
-- Fully ordered, so the two adapters return the same rows in the same sequence.
-- `coalesce` because NULLs sort FIRST here and LAST on Postgres; see
-- `./unclaimed-allocations.sql` for the long version.
order by date desc, transaction_id desc, coalesce(allocation_id, -1) desc
