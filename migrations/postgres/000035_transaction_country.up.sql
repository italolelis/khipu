/* ---------------------------------------------------------------------------
   A TRANSACTION RECORDS THE COUNTRY ITS SOURCE STATES IT WAS PAID IN (#150).
   The SQLite file carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE "transactions" ADD COLUMN "country" text;
