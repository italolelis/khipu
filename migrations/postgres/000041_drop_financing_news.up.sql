/* ---------------------------------------------------------------------------
   FINANCING NEWS LEAVES (#179, spec #170: Khipu calls no model). A check asked a
   model and its search backend what rounds a company had announced; with the call
   gone, nothing writes `financing_events` or the two employer columns that
   recorded the per-company consent and when a check last ran, and a table nothing
   keeps current is a stale copy of the reader's employment history.

   Hand-written, in the style of 000037: `migrations:generate` refuses once the
   chain passes the baseline. `migrations:check` proves the chain still builds
   what both schemas declare. The table goes first: it references `employers`.
   A plain DROP COLUMN for the two columns, as 000018 argues: neither is in an
   index, a key, a CHECK, a trigger or a view, so Postgres drops them in place
   without recreating `employers`. NOT NULL with a default does not stop it.
--------------------------------------------------------------------------- */

DROP TABLE "financing_events";
ALTER TABLE "employers" DROP COLUMN "watch_news";
ALTER TABLE "employers" DROP COLUMN "news_checked_at";
