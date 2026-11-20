-- Every credit into a set of accounts over a window, converted. Postgres.
--
-- The SQLite copy carries the argument for every choice here. Two things differ:
-- the account set is a real array matched with `= any($2)`, and no cast is
-- needed because nothing is counted or summed.
--
-- WHAT GOAL PACE IS READ FROM. `lib/goals/pace.ts` decides what the credits
-- MEAN (a standing transfer or a windfall); this only says what arrived. One row
-- per credit rather than a sum, because the distinction it exists for — one large
-- credit against a repeating one — is lost the moment two rows are added.
--
-- EVERY POSITIVE MOVEMENT COUNTS, internal or not. Salary paid straight into a
-- savings account is not a transfer between the reader's own accounts and is
-- real funding; filtering on `is_internal` would report that reader as saving
-- nothing. `transfer_peer_account_id` is returned so a transfer from one of their
-- own accounts can still be told from a stranger's payment.
--
-- SHARE MOVEMENTS ARE NOT ARRIVALS. A row with a `security_id` is a trade or a
-- delivery inside a brokerage account: a sale's proceeds are the account
-- changing shape, not money arriving, and counting them would read a
-- rebalance as saving.
--
-- THE WINDOW IS (from, to] and the bounds are parameters, as is the base
-- currency. `base_amount` is NULL when no rate exists for the day, never a 1:1
-- fallback — the pattern of `./monthly-income.sql`, whose argument for the FX
-- walk applies unchanged; the unconvertible row survives so the caller can say
-- it is short rather than have it vanish.
--
-- THE ACCOUNT SET IS A REAL ARRAY, as `./daily-nets.sql` binds one here.
-- Ordered on `id` after `date` so two credits on one day have one order on
-- both adapters.
with credits as (
  select
    t.id                         as id,
    t.account_id                 as account_id,
    t.date                       as on_date,
    t.amount                     as raw_amount,
    t.currency                   as currency,
    t.counterparty               as counterparty,
    t.description                as description,
    t.transfer_peer_account_id   as peer_account_id,
    case t.currency
      when 'GBp' then 'GBP'
      when 'GBX' then 'GBP'
      when 'USDT' then 'USD'
      when 'USDC' then 'USD'
      else t.currency
    end                          as quote
  from transactions t
  where t.user_id = $1
    and t.account_id = any($2)
    and t.amount > 0
    and t.security_id is null
    and t.date > $3
    and t.date <= $4
)
select
  c.account_id      as "accountId",
  c.on_date         as "date",
  c.raw_amount      as "amount",
  c.currency        as "currency",
  case
    when c.quote = $5 then c.raw_amount
    else c.raw_amount
         / (case when c.quote = 'EUR' then 1.0 else (
              select fx.rate from fx_rates fx
               where fx.quote = c.quote and fx.date <= c.on_date
               order by fx.date desc limit 1
           ) end)
         * (case when $5 = 'EUR' then 1.0 else (
              select fx.rate from fx_rates fx
               where fx.quote = $5 and fx.date <= c.on_date
               order by fx.date desc limit 1
           ) end)
  end               as "baseAmount",
  c.counterparty    as "counterparty",
  c.description     as "description",
  c.peer_account_id as "peerAccountId"
from credits c
order by c.on_date asc, c.id asc
