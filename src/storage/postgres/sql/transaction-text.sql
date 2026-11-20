-- Every transaction's text, for checking a model's proposal against real
-- data. Postgres.
--
-- The SQLite copy carries the argument for why this is unfiltered. Nothing
-- dialect-sensitive here beyond the placeholder: no count, no boolean, no
-- nullable sort key.
select counterparty, description
from transactions
where user_id = $1
order by id
