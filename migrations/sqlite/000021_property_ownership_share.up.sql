/* ---------------------------------------------------------------------------
   OWNERSHIP SHARE ON A PROPERTY (#48, ADR-0036). The part of a property that is
   the reader's, a fraction 0..1, so the forms of a Tax year, filed per person,
   take only their part of a jointly owned flat's interest and depreciation.
   NOT NULL DEFAULT 1: every property until now was wholly the reader's, and a
   row with no share would have to be guessed at. A plain ADD COLUMN with a
   constant default, which SQLite does in place without recreating `properties`.
--------------------------------------------------------------------------- */

ALTER TABLE `properties` ADD `ownership_share` real DEFAULT 1 NOT NULL;
