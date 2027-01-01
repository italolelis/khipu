-- Every dividend, one row per payer-day-currency, Security and leg, NET OF THE TAX
-- WITHHELD ON IT, oldest first. SQLite.
--
-- THE DIVIDEND-TYPED PREDICATE LIVES HERE, and `./performance-income.sql`,
-- `./monthly-income.sql`, `./income-months.sql` and `./monthly-payers.sql` repeat
-- it word for word (a `.sql` file cannot include another, and the reason these
-- are files at all — `sqlc` — rules out generating them). What keeps six copies
-- one predicate is `src/storage/__tests__/dividend-predicate.test.ts`, which
-- holds the canonical text and the list of files that must contain it; a file
-- that later needs the predicate (the spend queries leave dividends out of every
-- bucket) is ADDED TO THAT LIST, not retyped from memory.
--
--   dividend-typed   lower(description) like 'dividend%'
--                    and not like 'dividend tax%' and not like 'dividend reinvest%'
--                    and movement is null
--   its tax row      lower(description) like 'dividend tax%' and movement is null
--
-- WHY A PREFIX AND NOT A SUBSTRING. Trading 212 writes "Dividend <name>" and Degiro
-- "Dividend — <name>"; the substring this replaced also matched a SELL of a fund
-- with "Dividend" in its name, and "Dividend reinvestment" (a purchase, already
-- internal). `movement is null` is what keeps a sale of such a fund out even if its
-- description is ever changed to start with the word.
--
-- CASH BASIS AND SIGNED. Credits and reversals come out as separate rows, so that
-- `computeDividends` can take each reversal off a payment before it reads rhythm;
-- it adds a payer-day's rows back together for every cash figure. A LEG is the sign
-- of a dividend row and the OPPOSITE sign of a tax row: tax withheld nets into the
-- credit, tax returned into the reversal. A tax row can therefore stand alone and
-- POSITIVE (a refund), which is why `amount > 0` is gone.
--
-- `paid_on` is the Security paid on, and a row is grouped by it so a reversal cannot
-- take another Security's payment. A tax row without one takes the one its dividend
-- carries that day.
--
-- THE TAX NETTING IS DEGIRO-ONLY IN PRACTICE: Degiro books "Dividend tax withheld —
-- <name>" as its own ledger line, while Trading 212 reports the amount already net.
-- The page says "net of tax withheld where the broker reports it" for that reason;
-- this query cannot know which kind of broker a payer's rows came from, and does
-- not need to — a tax row either exists beside the dividend or it does not.
--
-- THE PAYER KEY IS THE COUNTERPARTY (the product name on both brokers), falling back
-- to the description. Both rows of a Degiro pair carry the same product, and Trading
-- 212's label is the instrument's name, so the same key names a payer on every
-- source. The ISIN is not used: a tax row whose ISIN column was blank would then
-- fail to find its dividend.
--
-- INTEREST IS NOT HERE. It used to share this read, which put cash interest on the
-- Dividends page; `./performance-income.sql` is the read that keeps interest, for
-- the return.
--
-- CURRENCY IS A COLUMN, AND `computeDividends` CONVERTS AT THE PAYMENT'S OWN DATE.
-- It used to sum `amount` across whatever currencies the payers happened to be in.
--
-- GROUPED BY THE CTE'S OWN COLUMNS, never by an output alias: AGENTS.md records
-- that `GROUP BY` prefers an input column to an output one in both dialects.
with family as (
  select
    t.date                                     as on_date,
    t.currency                                 as currency,
    coalesce(t.counterparty, t.description)    as payer,
    t.description                              as description,
    t.amount                                   as raw_amount,
    t.paid_on                                  as paid_on,
    case when lower(t.description) like 'dividend tax%' then 1 else 0 end as is_tax
  from transactions t
  where t.user_id = @userId
    and t.is_internal = 0
    and (
      (
        lower(t.description) like 'dividend%'
        and lower(t.description) not like 'dividend tax%'
        and lower(t.description) not like 'dividend reinvest%'
        and t.movement is null
      )
      or (lower(t.description) like 'dividend tax%' and t.movement is null)
    )
),
legs as (
  select
    on_date, currency, payer, description, raw_amount, is_tax,
    coalesce(paid_on, case when is_tax = 1 then
      max(case when is_tax = 0 then paid_on end) over (partition by on_date, currency, payer)
    end)                                       as security,
    case when (raw_amount > 0) = (is_tax = 0) then 1 else -1 end as leg
  from family
)
select
  on_date                       as "date",
  sum(raw_amount)               as "amount",
  payer                         as "payer",
  /* THE DIVIDEND'S OWN WORDING where there is one, so a payer's row is not labelled
     by its tax line; the tax line's only when it stands alone (a refund). */
  coalesce(min(case when is_tax = 0 then description end), min(description))
                                as "description",
  currency                      as "currency",
  security                      as "paidOn"
from legs
group by on_date, currency, payer, security, leg
order by on_date, payer, currency, coalesce(security, ''), leg
