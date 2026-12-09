/* ---------------------------------------------------------------------------
   THE bunq SWITCH (#86). The SQLite file carries the argument for each column.
--------------------------------------------------------------------------- */

ALTER TABLE "connections" ADD COLUMN "last_day" text;
ALTER TABLE "connections" ADD COLUMN "key_revoked_at" integer;
ALTER TABLE "connections" ADD COLUMN "cost_accepted_at" integer;
ALTER TABLE "connections" ADD COLUMN "rate_limited_at" integer;
ALTER TABLE "route_comparisons" ADD COLUMN "api_internal" integer;
ALTER TABLE "route_comparisons" ADD COLUMN "aggregator_internal" integer;
