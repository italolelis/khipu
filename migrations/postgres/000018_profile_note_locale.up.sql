/* ---------------------------------------------------------------------------
   TWO PROFILE COLUMNS NOTHING READ (khipu-private#432). `note` was labelled "Subtitle
   shown on the dashboard" and no page ever showed it; `locale` was labelled
   "Number format" and formatted only Import history's dates, which now follow
   the date-format preference. A setting that changes nothing is the most
   confusing field on a form, so both go rather than being relabelled
   (ADR-0033). A plain DROP COLUMN: neither column is in an index, a key, a
   CHECK, a trigger or a view, so Postgres drops both in place without recreating
   `meta`. NOT NULL with a default does not stop it.
--------------------------------------------------------------------------- */

ALTER TABLE "meta" DROP COLUMN "note";
ALTER TABLE "meta" DROP COLUMN "locale";
