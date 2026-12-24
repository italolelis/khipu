/* ---------------------------------------------------------------------------
   A TRANSACTION RECORDS WHAT A FOREIGN PAYMENT ACTUALLY CHARGED (#151).
   The SQLite file carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE "transactions" ADD COLUMN "original_amount" double precision;
ALTER TABLE "transactions" ADD COLUMN "original_currency" text;
