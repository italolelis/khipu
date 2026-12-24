/* ---------------------------------------------------------------------------
   EACH ACCOUNT'S LATEST DAY HAS ITS OWN INDEX (#135). `account-activity.sql`
   takes `max(date)` per account on every dashboard page, and with no index on
   all three columns Postgres walked the date index backwards past every other
   account's rows. `schema.ts` carries the argument for the column order and
   for leaving `date` ascending.

   drizzle-kit's statement, copied in: `migrations:generate` refuses once the
   chain passes the baseline. An index only, so no table is recreated.
--------------------------------------------------------------------------- */

CREATE INDEX `tx_account_user_date` ON `transactions` (`account_id`,`user_id`,`date`);
