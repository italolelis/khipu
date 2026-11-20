/* ---------------------------------------------------------------------------
   WHO flagged a transaction internal: `adapter | netting | rule | own_name |
   manual`, or NULL. Three writers set `is_internal` (the importer, transfer
   netting, a person) and nothing recorded which, so the importer could not
   leave a hand-set flag alone and netting could not tell a declared gap (the
   owner's own name, no peer account) from a paired transfer. A nullable
   column, so SQLite adds it in place without recreating `transactions`.
   Existing rows stay NULL, which every reader treats as "no author recorded".
--------------------------------------------------------------------------- */

ALTER TABLE `transactions` ADD `internal_reason` text;
