/* ---------------------------------------------------------------------------
   ADVICE LEAVES KHIPU (#174, ADR-0043, ADR-0044). The table cached the model's
   written advice for the Insights page, one row per reader, keyed on a hash of
   the figures it was written from. Khipu calls no model now and the page is
   gone, so nothing reads or writes it; no other table changes.

   drizzle-kit's statement, copied in: `migrations:generate` refuses once the
   chain passes the baseline. A table dropped with nothing pointing at it, so
   nothing else is touched.
--------------------------------------------------------------------------- */

DROP TABLE "advice" CASCADE;
