/* ---------------------------------------------------------------------------
   WHAT A BANK SENDS, ON ITS CONNECTION (#82, spec #73 stories 22, 23, 31).

   A bank read through the Aggregator states, at every fetch, which optional fields
   it left out, which booked rows it refused and why, and when it withheld a
   balance. That report is kept on the bank's `aggregator` Connection as JSON, so
   the Connections row and the Accounts route can say it without asking the bank.
   Rewritten by every fetch: a projection of the latest one, never a history.

   A plain nullable ADD COLUMN, which SQLite does in place.
--------------------------------------------------------------------------- */

ALTER TABLE `connections` ADD `feed` text;
