/* ---------------------------------------------------------------------------
   AN OVERRIDE REMEMBERS WHICH PROVIDER VERIFIED IT (ADR-0041). Hand-written, in
   the style of 000032: `migrations:generate` refuses once the chain passes the
   baseline. The column is nullable and added with no default, so SQLite adds it
   in place and no table is recreated.

   security_overrides.provider   the provider that verified or resolved the
                                 reader's listing, and so the one that prices
                                 it. Null for every existing row, which keeps
                                 being priced where the reader's route sends it

   `schema.ts` carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE `security_overrides` ADD `provider` text;
