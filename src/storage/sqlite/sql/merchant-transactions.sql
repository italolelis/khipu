-- The rows that share one Transaction's merchant and Category. SQLite.
--
-- THE MERCHANT EXPRESSION IS `./review-groups.sql`'s, CHARACTER FOR CHARACTER, so
-- the drawer's "every row of this merchant" and Review's group are one
-- definition. It used to be a second one in TypeScript (`trim().toLowerCase()`),
-- which is Unicode-aware where SQLite's `lower()` is ASCII-only, so the two
-- could name different rows for a merchant with a non-ASCII capital.
--
-- "SAME CATEGORY" IS NULL-SAFE (`is`): an unfiled row's merchant-mates are the
-- other unfiled rows, and a plain `=` would match none of them. Any currency:
-- the drawer files by merchant, and a Rule matches across currencies.
select t.id
from transactions t
join transactions me on me.id = @transactionId and me.user_id = t.user_id
where t.user_id = @userId
  and t.category_id is me.category_id
  and lower(trim(coalesce(nullif(trim(t.counterparty), ''), t.description)))
    = lower(trim(coalesce(nullif(trim(me.counterparty), ''), me.description)))
order by t.id
