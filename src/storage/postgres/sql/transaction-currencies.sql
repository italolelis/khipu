-- The distinct currencies transactions in this set of accounts were
-- recorded in. Postgres.
--
-- THE ACCOUNT SET IS A REAL ARRAY, matched with `= any($2)` — see
-- `./security-moves.sql` for the argument that this is not a transliteration
-- of the SQLite `json_each`. An empty array answers no rows for the same
-- reason: `x = any('{}')` is false, never true and never null.
select distinct t.currency as "currency"
from transactions t
where t.user_id = $1
  and t.account_id = any($2)
