/* ---------------------------------------------------------------------------
   OCCUPATION ON THE PROFILE (#57, ADR-0037). What the reader does for a living, free
   text, beside their residence: the Work expense proposal prefills from it. Nullable
   with no default, because no reader has said yet and a guessed occupation would be
   worse than none. A plain ADD COLUMN, which SQLite does in place without
   recreating `meta`.
--------------------------------------------------------------------------- */

ALTER TABLE `meta` ADD `occupation` text;
