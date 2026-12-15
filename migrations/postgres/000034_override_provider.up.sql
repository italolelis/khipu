/* ---------------------------------------------------------------------------
   AN OVERRIDE REMEMBERS WHICH PROVIDER VERIFIED IT (ADR-0041). The SQLite file
   carries the argument.
--------------------------------------------------------------------------- */

ALTER TABLE "security_overrides" ADD COLUMN "provider" text;
