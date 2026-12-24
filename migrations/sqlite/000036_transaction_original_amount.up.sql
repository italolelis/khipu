/* ---------------------------------------------------------------------------
   A TRANSACTION RECORDS WHAT A FOREIGN PAYMENT ACTUALLY CHARGED (#151).
   Hand-written, in the style of 000035: `migrations:generate` refuses once the
   chain passes the baseline. Nullable and added with no default, so SQLite adds
   them in place and no table is recreated.

   transactions.original_amount     the figure in the currency the payment was
                                    made in, signed as `amount` is
   transactions.original_currency   ISO 4217, never the row's own currency

   Both or neither, only where the Source states them. Null for every existing
   row: nothing is backfilled, and re-importing a statement fills them.
   `schema.ts` carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE `transactions` ADD `original_amount` real;
ALTER TABLE `transactions` ADD `original_currency` text;
