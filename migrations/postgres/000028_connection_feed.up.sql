/* What a bank sends, on its Connection (#82). The SQLite twin carries the argument. */

ALTER TABLE "connections" ADD COLUMN "feed" text;
