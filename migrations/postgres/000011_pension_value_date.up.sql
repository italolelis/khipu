/* ---------------------------------------------------------------------------
   The day a Reported pension's value was given for (khipu-private#60). Its provider
   publishes one figure and nothing can refresh it, so the figure travels with
   its date. Nullable: existing rows stay NULL and the reading says no date was
   given rather than presenting an old statement as today's.
--------------------------------------------------------------------------- */

ALTER TABLE "pensions" ADD COLUMN "value_date" text;
