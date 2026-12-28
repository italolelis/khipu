/* ---------------------------------------------------------------------------
   A CONSENT IN FLIGHT KNOWS WHETHER AN APP STARTED IT (#192, ADR-0045). Hand-written,
   in the style of 000032: `migrations:generate` refuses once the chain passes the
   baseline. A constant default, so SQLite adds the column in place and no table is
   recreated.

   consent_states.started_by_app   the bank's answer is forwarded to the native app.
                                   False for every existing row: only the web could
                                   start one before this.
--------------------------------------------------------------------------- */

ALTER TABLE `consent_states` ADD `started_by_app` integer DEFAULT false NOT NULL;
