-- Every dividend, one row per payer-day-currency-instrument, NET OF THE TAX WITHHELD ON IT,
-- oldest first. SQLite.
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
-- CASH BASIS, NET PER PAYER-DAY. A broker that reverses a payment books the credit,
-- the reversal and a second credit — at different amounts, over two days, when it
-- restates in bulk — and counting only the positive rows read twenty on ten. The
-- rows are SUMMED SIGNED per (day, currency, payer, instrument), so a reversal cancels what it
-- reverses and a withholding-tax row lands on the payment it was taken from. A tax
-- row can be POSITIVE too (a refund), which is why `amount > 0` is gone.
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
    t.security_id                              as security_id,
    t.amount                                   as raw_amount,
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
-- TWO INSTRUMENTS UNDER ONE NAME PAYING ON ONE DAY ARE TWO ROWS. Grouping them by the
-- name alone merged them onto the lower id (`min`), and a sold position's id then took
-- the held one's payment and its forecast. So an identified row is grouped by its
-- instrument, and `named` counts the instruments a payer-day names.
named as (
  select on_date, currency, payer,
         min(security_id)                as only_id,
         count(distinct security_id)     as ids
  from family
  where security_id is not null
  group by on_date, currency, payer
),
-- AN UNIDENTIFIED ROW STILL NETS AGAINST ITS DIVIDEND. A withholding-tax line the
-- broker did not tie to an instrument takes the one instrument its payer-day names,
-- so it lands on that dividend. When two instruments share the name that day it is
-- not guessed onto either: it keeps no instrument and stays under the name.
filed as (
  select
    f.on_date, f.currency, f.payer, f.description, f.raw_amount, f.is_tax,
    case
      when f.security_id is not null then f.security_id
      when n.ids = 1 then n.only_id
    end                                       as instrument
  from family f
  left join named n
    on n.on_date = f.on_date and n.currency = f.currency and n.payer = f.payer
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
  /* THE INSTRUMENT the row is filed under (see `filed`), so a payer can be matched to
     a holding by what it IS and not by what it is called. Null when the row names no
     instrument and its payer-day names two. */
  instrument                    as "securityId"
from filed
group by on_date, currency, payer, instrument
order by on_date, payer, currency, coalesce(instrument, '')
