-- The distinct currencies transactions in this set of accounts were
-- recorded in. SQLite.
--
-- THE ACCOUNT SET IS BOUND AS JSON, exactly as `./security-moves.sql` binds
-- one — SQLite has no array type, so `json_each` turns the JSON array back
-- into rows. See that file for why neither dialect's copy is a
-- transliteration of the other.
--
-- AN EMPTY LIST RETURNS NO ROWS, which `lib/balances.ts` reads as "nothing to
-- check" rather than "one currency": `json_each('[]')` yields nothing, so
-- `currencies.length !== 1` is true and the precondition correctly refuses.
select distinct t.currency as "currency"
from transactions t
where t.user_id = @userId
  and t.account_id in (select value from json_each(@accountIds))
