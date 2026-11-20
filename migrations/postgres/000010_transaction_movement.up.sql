/* ---------------------------------------------------------------------------
   What kind of share movement a transaction is (khipu-private#99): `trade`, `transfer`, or
   NULL when the source did not say. A nullable column, so SQLite adds it in
   place without recreating "transactions". Existing rows stay NULL, which the
   ledger reads as unknown and treats as it always has.
--------------------------------------------------------------------------- */

ALTER TABLE "transactions" ADD COLUMN "movement" text;
