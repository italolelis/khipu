-- Every transaction's text, for checking a model's proposal against real
-- data. SQLite.
--
-- EVERY ROW, UNFILTERED, WHICH IS `src/lib/ai/actions.ts`'s OWN CHOICE AND NOT
-- SOMETHING TO NARROW HERE. `validateProposal` needs the corpus a pattern
-- would actually match against, not merely the uncategorised tail — a rule
-- proposed for spend that is already filed is exactly as wrong as one for spend
-- that is not. This was the shape before the migration; the port is asked to
-- answer the same question, not a cheaper one.
select counterparty, description
from transactions
where user_id = @userId
order by id
