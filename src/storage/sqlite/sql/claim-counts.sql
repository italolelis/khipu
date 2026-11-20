-- How many transactions each claimant of one kind has taken. SQLite.
--
-- COUNTED OFF THE VIEW, NOT OFF THE COST AND INSTALMENT ROWS. Those would give
-- a plausible number derived from a different rule, and the whole point of this
-- figure is to explain an exclusion the VIEW performed — so it has to be the
-- same source. `src/db/allocations.ts` derives the claim from the cost rows
-- precisely so that deleting a cost releases the transaction with no second
-- write to forget; counting the cost rows here would be a second derivation
-- that drifts the first time the first one changes.
--
-- `distinct` BECAUSE ONE TRANSACTION CAN BE CLAIMED TWICE. A German notary
-- invoice split into an acquisition line and a financing line is two
-- allocations of one payment, and both may be costs of the same property. The
-- reader is being told how many PAYMENTS left their spending, so one payment
-- claimed twice counts once.
--
-- THE ONE QUERY IN THE REPOSITORY THAT NAMES THE KIND *AND* READS THE ID, and
-- `src/db/allocations.ts` says why that combination is the dangerous one:
-- "reading the id WITHOUT the kind is the one thing that is always wrong: the
-- ids come from different tables and nothing about a bare integer says which."
-- Every other reader asks "has anything claimed this" and tests the kind for
-- null. Doing that here would count an equity payout as a property's claim.
--
-- THE KIND IS BOUND RATHER THAN WRITTEN OUT. It is minted by
-- `PROPERTY_CLAIM` in `src/db/allocations.ts`, whose comment records the
-- failure mode: a typo in a matched literal returns no rows, which reads on
-- screen as a property having claimed nothing rather than as a bug. One
-- spelling, in the module that produces it.
--
-- ONLY WHAT THE RUN RATE WOULD OTHERWISE HAVE COUNTED. The screen says these
-- payments are excluded from spending, so counting a positive loan drawdown or
-- an internal transfer would make that sentence false.
select
  claimed_by_id                  as "claimantId",
  count(distinct transaction_id) as "transactions"
from transaction_allocations
where user_id = @userId
  and claimed_by_kind = @kind
  and amount < 0
  and is_internal = 0
group by claimed_by_id
-- ORDERED SO THE TWO ADAPTERS ANSWER IN THE SAME SEQUENCE. The caller folds
-- this into a Map and would not notice, which is exactly why it is here: a
-- parity suite that compares row for row can only do so if both sides agree,
-- and `claimed_by_id` is NOT NULL for every row a non-null kind selects.
order by claimed_by_id
