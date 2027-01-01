/* ---------------------------------------------------------------------------
   THE TAX PACK LEAVES CORE (#177, spec #170, ADR-0044). Tax years, Form inputs,
   Line overrides, documents, filing, residence per year and the year's
   occupation were read and written by the Tax pack and nothing else, and the
   pack is gone. `meta` loses the three columns only the pack wrote: the
   marginal rate, whether it was typed or derived, and the answers to a pack's
   own questions (`tax_inputs`). `meta.residence`, `meta.occupation` and
   `meta.tax_notes` stay, as profile fields do (ADR-0044).

   drizzle-kit's statements, copied in: `migrations:generate` refuses once the
   chain passes the baseline, so they were derived by `drizzle-kit generate`
   diffing the previous schema against this one. Drops only, so no surviving
   table is recreated (SQLite drops each column in place). THE DATA IN THEM IS
   GONE AFTER THIS: back up first (`docs/self-hosting/backups.md`).
--------------------------------------------------------------------------- */

DROP TABLE "tax_document_marks" CASCADE;
DROP TABLE "tax_filed_snapshots" CASCADE;
DROP TABLE "tax_line_marks" CASCADE;
DROP TABLE "tax_occupations" CASCADE;
DROP TABLE "tax_residences" CASCADE;
ALTER TABLE "meta" DROP COLUMN "marginal_rate";
ALTER TABLE "meta" DROP COLUMN "marginal_rate_source";
ALTER TABLE "meta" DROP COLUMN "tax_inputs";
