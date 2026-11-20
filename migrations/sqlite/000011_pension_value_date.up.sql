/* ---------------------------------------------------------------------------
   The day a Reported pension's value was given for (khipu-private#60). Its provider
   publishes one figure and nothing can refresh it, so the figure travels with
   its date. A nullable column, so SQLite adds it in place without recreating
   `pensions`; existing rows stay NULL and the reading says no date was given
   rather than presenting an old statement as today's.
--------------------------------------------------------------------------- */

ALTER TABLE `pensions` ADD `value_date` text;
