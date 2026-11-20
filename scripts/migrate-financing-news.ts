#!/usr/bin/env tsx
/* ---------------------------------------------------------------------------
   Two columns on `employers` and one new table, by hand.

   WHY NOT `db:push`. Adding a column to `employers` makes drizzle-kit recreate
   the table, and a recreate that does not carry the rows across exits 0 and
   prints "Changes applied". The rehearsal in `scripts/db-push.ts` caught exactly
   that here — every employer row gone, and the grants with them, since the grants
   cascade off the employer — and told this script to exist. Nothing below recreates
   anything: two ALTER TABLE ADD COLUMN, which SQLite performs in place, and one
   CREATE TABLE, which touches no existing row.

   WHAT IS BEING ADDED, AND WHY.

     employers.watch_news        Financing-news checks are per company and OFF
                                 until asked for. A check sends the company's
                                 name to OpenRouter and onward to a search
                                 backend OpenRouter picks — two hops off a
                                 machine whose whole pitch is that data stays on
                                 it. The default lives in the column so it holds
                                 without anyone remembering to pass `false`.

     employers.news_checked_at   NULL means nobody has looked. Distinct from
                                 "looked and found nothing", which is this set
                                 and no `financing_events` rows. Without the
                                 column those two render identically, and the
                                 quiet one reads as an all-clear.

     financing_events            What a check found: the event, its date, the
                                 article and the sentence. THERE IS NO SHARE
                                 COUNT COLUMN and there will not be one — an
                                 article stating a valuation does not contain a
                                 fully-diluted count, and that count is the
                                 denominator a payout rests on.

   The DDL is not hand-typed. It came from `drizzle-kit push` against an EMPTY
   throwaway database, so it cannot drift from what the ORM queries against.
   Regenerate it the same way:

       KHIPU_DB=.tmp/ref.db npx drizzle-kit push --force
       sqlite3 .tmp/ref.db ".schema employers" ".schema financing_events"

   Idempotent. Run it twice and the second run does nothing.

       npx tsx scripts/migrate-financing-news.ts

   Rehearse first, always:

       sqlite3 data/khipu.db "VACUUM INTO '.tmp/rehearse.db'"
       KHIPU_DB=.tmp/rehearse.db npx tsx scripts/migrate-financing-news.ts
--------------------------------------------------------------------------- */
import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";

const path = process.env.KHIPU_DB ?? "data/khipu.db";
if (!existsSync(path)) {
  console.error(`No database at ${path}.`);
  process.exit(1);
}

const db = new Database(path);

const tableExists = (name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
const count = (name: string) =>
  tableExists(name) ? (db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get() as { n: number }).n : 0;
const hasColumn = (table: string, column: string) =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>)
    .some((c) => c.name === column);

/* A CENSUS BEFORE AND AFTER, every table enumerated rather than a watch list
   somebody has to remember to extend. The failure this guards is silent: a
   migration that empties a table still exits 0. Same shape as
   `migrate-property-claim.ts`, and for the same reason. */
const census = () => Object.fromEntries(
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>).map((r) => [r.name, count(r.name)]),
);
const before = census();

function proveNothingLost() {
  const after = census();
  const lost = Object.entries(before).filter(([t, n]) => (after[t] ?? -1) < n);
  if (!lost.length) return;
  console.error("\nROWS WERE LOST. Restore the backup.");
  for (const [t, n] of lost) console.error(`  ${t}: ${n} → ${after[t] ?? "TABLE GONE"}`);
  process.exit(1);
}

/* VACUUM INTO, never a file copy: the database runs in WAL mode, so the .db file
   alone is not a consistent snapshot. Skipped under KHIPU_DB, which is already a
   rehearsal on a copy. Timestamped because VACUUM INTO refuses an existing file. */
if (!process.env.KHIPU_DB) {
  mkdirSync(".tmp", { recursive: true });
  const backup = `.tmp/khipu-before-financing-news-${Date.now()}.db`;
  db.prepare("VACUUM INTO ?").run(backup);
  console.log(`Backup: ${backup}`);
}

if (!tableExists("employers")) {
  console.error("No `employers` table. This migration adds columns to it.");
  process.exit(1);
}

/* ---- 1. The two columns ------------------------------------------------- */
const COLUMNS: Array<[string, string, string]> = [
  ["employers", "watch_news",
    "ALTER TABLE `employers` ADD COLUMN `watch_news` integer DEFAULT false NOT NULL"],
  ["employers", "news_checked_at",
    "ALTER TABLE `employers` ADD COLUMN `news_checked_at` text"],
];

let added = 0;
for (const [table, column, ddl] of COLUMNS) {
  if (hasColumn(table, column)) { console.log(`  = ${table}.${column} already there`); continue; }
  db.exec(ddl);
  console.log(`  + ${table}.${column}`);
  added++;
}

/* ---- 2. The table ------------------------------------------------------- */
const TABLE = `
CREATE TABLE \`financing_events\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`employer_id\` integer NOT NULL,
	\`event\` text NOT NULL,
	\`on\` text NOT NULL,
	\`url\` text NOT NULL,
	\`source\` text NOT NULL,
	\`valuation\` real,
	\`valuation_currency\` text,
	\`found_at\` text NOT NULL,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`employer_id\`) REFERENCES \`employers\`(\`id\`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX \`financing_events_url\` ON \`financing_events\` (\`user_id\`,\`employer_id\`,\`url\`);
`;

if (tableExists("financing_events")) {
  console.log("  = financing_events already there");
} else {
  db.exec(TABLE);
  console.log("  + financing_events");
  added++;
}

proveNothingLost();
console.log(added ? `\nDone. ${added} change${added === 1 ? "" : "s"}.` : "\nNothing to do.");
