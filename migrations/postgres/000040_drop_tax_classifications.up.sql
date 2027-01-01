/* ---------------------------------------------------------------------------
   TAX CLASSIFICATION OF SECURITIES IS REMOVED (#176, spec #170, ADR-0044).
   `tax_classifications` held a reader's, a Source's or a model's statement of
   what a Security is for one country's tax forms. Nothing reads or writes it
   any more: a fund's type is unknown and the lines it decided withhold.

   drizzle-kit's statement, from diffing the schemas before and after:
   `migrations:generate` refuses once the chain passes the baseline. A table
   only this feature owned, so no surviving table is recreated.
--------------------------------------------------------------------------- */

DROP TABLE "tax_classifications" CASCADE;
