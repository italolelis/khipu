/* ---------------------------------------------------------------------------
   DAY COUNT ON A LOAN (#42): thirty-360 | actual-360 | actual-365, the clause in
   the contract that says how a period's interest is counted. NULL is "not
   declared", which every loan until now is: the forecast assumes 30/360 for it and
   says so. No default and no backfill, because either would record an assumption as
   something the reader said.

   Hand-written, in the style of 000033: `migrations:generate` refuses once the
   chain passes the baseline. A plain ADD COLUMN, which SQLite does in place
   without recreating `loans`.
--------------------------------------------------------------------------- */

ALTER TABLE `loans` ADD `day_count` text;
