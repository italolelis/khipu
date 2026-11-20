/* A finished job's result, kept 24 hours (ADR-0009). See the SQLite twin. */

ALTER TABLE "jobs" ADD COLUMN "result" text;
ALTER TABLE "jobs" ADD COLUMN "result_expires_at" integer;
