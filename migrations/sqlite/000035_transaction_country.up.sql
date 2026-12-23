/* ---------------------------------------------------------------------------
   A TRANSACTION RECORDS THE COUNTRY ITS SOURCE STATES IT WAS PAID IN (#150).
   Hand-written, in the style of 000034: `migrations:generate` refuses once the
   chain passes the baseline. Nullable and added with no default, so SQLite adds
   it in place and no table is recreated.

   transactions.country   ISO 3166-1 alpha-2, only where the Source states it.
                          Null for every existing row: nothing is backfilled

   `schema.ts` carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE `transactions` ADD `country` text;
