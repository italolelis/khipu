-- Coin positions, derived from every crypto transaction a user has. SQLite.
--
-- DERIVED AND NEVER ACCUMULATED, which is what makes the crypto import
-- idempotent at all: summed from the transactions, so a re-import cannot double
-- a position and a refused row cannot leave one claiming coins nobody bought.
-- Holdings are a snapshot everywhere else in this app and they are a snapshot
-- here too.
--
-- `cost` IS `sum(-t.amount)` AND IS THEREFORE POSITIVE. A purchase is money
-- out, so the amounts are negative; a cost basis is not. Getting this backwards
-- puts a negative cost on a position, which reads on screen as a holding that
-- paid the reader to acquire it.
--
-- GROUPED ON `t.security_id`, THE INPUT COLUMN NAME, AND NEVER ON THE ALIAS.
-- AGENTS.md § Traps → Persistence: "`GROUP BY` prefers an INPUT column name to
-- an output one, in BOTH dialects… Worse than the `HAVING` trap because it is
-- silent on SQLite." The alias here is `securityId` and the column is
-- `security_id`, two different spellings, so there is nothing to shadow and
-- nothing to bind wrongly — which is the state the rule asks for rather than a
-- coincidence to be preserved by accident. A future edit that aliased this
-- `security_id` would reintroduce the trap.
--
-- THE `HAVING` REPEATS THE EXPRESSION rather than naming an output column, for
-- the other half of the same trap: SQLite resolves a bare column in `HAVING` to
-- the SOURCE column, and Postgres accepts no output alias in `HAVING` at all.
-- `having sum(t.quantity) <> 0` is the one spelling both dialects agree on.
--
-- `<> 0` AND NOT `> 0`. A coin sold in full sums to zero and must drop out —
-- otherwise the snapshot holds a position of nothing, which the portfolio counts
-- as an instrument it has no price for. A NEGATIVE sum is a short or an export
-- that lost its buys, and it stays in the answer deliberately: a position the
-- reader cannot possibly hold is a thing to see, not to filter.
--
-- `security_id LIKE 'coin:%'` IS THE NAMESPACE AND NOT A GUESS ABOUT THE
-- IDENTIFIER'S SHAPE. `securityKeyFor` in `src/lib/prices/sync.ts` mints that
-- prefix, and the colon is only ever there because this app put it there.
select
  t.security_id     as "securityId",
  sum(t.quantity)   as "quantity",
  sum(-t.amount)    as "cost"
from transactions t
where t.user_id = @userId
  and t.security_id like 'coin:%'
  and t.quantity is not null
group by t.security_id
having sum(t.quantity) <> 0
