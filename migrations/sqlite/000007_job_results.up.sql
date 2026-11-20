/* ---------------------------------------------------------------------------
   A finished job's result, kept 24 hours (ADR-0009). `result` is JSON text and
   `result_expires_at` is unix seconds; both are cleared together once it passes.
   Two nullable columns, so SQLite adds them in place without recreating `jobs`.
--------------------------------------------------------------------------- */

ALTER TABLE `jobs` ADD `result` text;
ALTER TABLE `jobs` ADD `result_expires_at` integer;
