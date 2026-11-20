-- Transactions a crypto trade could already be represented by. SQLite.
--
-- THIS SOURCE'S OWN ACCOUNTS ARE EXCLUDED, AND THAT IS NOT AN OPTIMISATION.
-- You enrich a BANK transaction and you create on your own custody account;
-- feeding its own creations back in would make the second import re-decide the
-- first, and a created debit would then "enrich" itself into a different shape
-- on every run. The exclusion is what makes the crypto import idempotent.
--
-- FOUR COLUMNS AND DELIBERATELY NOT THE DESCRIPTION. `reconcile.ts` matches a
-- trade to a debit on date, amount and currency and nothing else, because a
-- bank's wording for a card payment to an exchange carries no information about
-- which coin it bought. A description in the row would invite a match on it,
-- and a match on prose is a match that works until somebody changes a label.
--
-- `not like` RATHER THAN A NEGATED `IN`. The prefix is bound as
-- `${CRYPTO_SOURCE}-%` by the adapter, exactly as `source-holdings.sql` binds
-- its positive counterpart.
--
-- AN ACCOUNT WITH A NULL `source_key` — ONE SOMEBODY TYPED IN — IS A
-- CANDIDATE TOO, AND UNTIL khipu-private#176 IT WAS NOT. `a.source_key not like @prefix`
-- evaluates to NULL, not true, for such a row under three-valued logic, so the
-- row was filtered out; the consequence was that a coin bought from a
-- hand-added account was CREATED as a second debit beside the real one instead
-- of enriching it, and the position was then priced twice. Both dialects were
-- wrong in the same direction and by the same amount, which is exactly why no
-- parity check between them could ever have caught it — the fix has to land on
-- both files in the same change, which khipu-private#176 is. `or a.source_key is null`
-- below is that fix: a hand-added account has nothing to exclude by prefix, so
-- it is always a candidate rather than never one.
--
-- THE TENANCY PREDICATE IS ON BOTH SIDES OF THE JOIN — `account-totals.sql`
-- carries that argument.
--
-- NO `ORDER BY`: the reconciler indexes these and claims them by id, and the
-- one thing it must not depend on is the sequence a database happened to
-- return. `reconcile.ts` owns the ordering it needs.
select
  t.id        as "id",
  t.date      as "date",
  t.amount    as "amount",
  t.currency  as "currency"
from transactions t
join accounts a
  on a.id = t.account_id
 and a.user_id = t.user_id
where t.user_id = @userId
  and (a.source_key not like @prefix or a.source_key is null)
