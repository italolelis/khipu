/* Which Route delivered a transaction (#84, ADR-0015). The SQLite twin carries the argument. */

ALTER TABLE "transactions" ADD COLUMN "route" text;
