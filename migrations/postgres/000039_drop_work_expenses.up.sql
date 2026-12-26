/* ---------------------------------------------------------------------------
   WORK EXPENSES LEAVE KHIPU (#175, ADR-0043, ADR-0044). The table held the
   Transactions a reader confirmed they spent for their job and a model's
   proposals about the rest (#58, ADR-0037). Nothing in core read it, so it goes
   with the feature; no other table changes.

   drizzle-kit's statement, copied in: `migrations:generate` refuses once the
   chain passes the baseline. A table dropped with nothing pointing at it, so
   nothing else is touched.
--------------------------------------------------------------------------- */

DROP TABLE "work_expenses" CASCADE;
