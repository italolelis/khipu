#!/usr/bin/env tsx
/* ---------------------------------------------------------------------------
   A leaving date, and a payout that is owed rather than received.

   WHY NOT `db:push`. Adding a column to `employers` makes drizzle-kit recreate
   the table, and a recreate that does not carry the rows across exits 0 and
   prints "Changes applied" — it has destroyed this database once already, and
   the rehearsal in `scripts/db-push.ts` caught it doing so again on the previous
   migration.

   WHAT IS BEING ADDED, AND WHY.

     employers.left_on       The day employment ended. Vesting stops here, and
                             without it every figure for a former employer is
                             wrong in the OPTIMISTIC direction: a four-year
                             schedule left after two goes on vesting for the two
                             years the reader was not there. A 48-month grant
                             from a former employer would report 42 months of
                             vesting.

     liquidations.due_on     Money agreed and not yet paid. An acquisition
                             routinely settles part on signing and the rest months
                             later, and the second instalment could not be
                             recorded at all: the reader either invented a
                             received date, which reports money they do not have,
                             or left it out and lost a contractual receivable.

   AND ONE THING THAT IS NOT AN ADD. `liquidations.received_on` was NOT NULL, and
   null is now how a row says the money has not arrived. SQLite cannot drop a NOT
   NULL in place, so THIS ONE IS A REBUILD — the only kind of change this script
   would otherwise exist to avoid. It is done the long way round on purpose:
   inside a transaction, with an explicit column list on the INSERT ... SELECT so
   a reordered schema cannot silently shift values between columns, with the
   indexes recreated, and with the census below proving the row count survived.

   The DDL is not hand-typed. It came from `drizzle-kit push` against an EMPTY
   throwaway database, so it cannot drift from what the ORM queries against:

       KHIPU_DB=.tmp/ref.db npx drizzle-kit push --force
       sqlite3 .tmp/ref.db ".schema liquidations" ".schema employers"

   Idempotent. Run it twice and the second run does nothing.

       npx tsx scripts/migrate-leaver.ts

   Rehearse first, always:

       sqlite3 data/khipu.db "VACUUM INTO '.tmp/rehearse.db'"
       KHIPU_DB=.tmp/rehearse.db npx tsx scripts/migrate-leaver.ts
--------------------------------------------------------------------------- */
import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { syncAllocationsView } from "../src/db/allocations";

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
const isNotNull = (table: string, column: string) =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; notnull: number }>)
    .some((c) => c.name === column && c.notnull === 1);

/* A CENSUS BEFORE AND AFTER, every table enumerated rather than a watch list
   somebody has to remember to extend. It matters more here than in the previous
   two migrations, because this one really does drop a table and build it again. */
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
  const backup = `.tmp/khipu-before-leaver-${Date.now()}.db`;
  db.prepare("VACUUM INTO ?").run(backup);
  console.log(`Backup: ${backup}`);
}

for (const t of ["employers", "liquidations"]) {
  if (!tableExists(t)) {
    console.error(`No \`${t}\` table. This migration alters what the equity work created.`);
    process.exit(1);
  }
}

/* ---- 1. The two columns, added in place ---------------------------------- */
const COLUMNS: Array<[string, string, string]> = [
  ["employers", "left_on", "ALTER TABLE `employers` ADD COLUMN `left_on` text"],
  ["liquidations", "due_on", "ALTER TABLE `liquidations` ADD COLUMN `due_on` text"],
];

let changed = 0;
for (const [table, column, ddl] of COLUMNS) {
  if (hasColumn(table, column)) { console.log(`  = ${table}.${column} already there`); continue; }
  db.exec(ddl);
  console.log(`  + ${table}.${column}`);
  changed++;
}

/* ---- 2. The one constraint that cannot be altered in place --------------- */
if (!isNotNull("liquidations", "received_on")) {
  console.log("  = liquidations.received_on already nullable");
} else {
  /* THE COLUMN LIST IS WRITTEN OUT ON BOTH SIDES. `INSERT INTO new SELECT * FROM
     old` is the version of this that corrupts data silently: `due_on` was just
     appended to the old table, so the two column ORDERS now differ, and a
     positional copy would write dates into `transaction_id`. Naming them makes
     the copy independent of order. */
  const COPIED = [
    "id", "user_id", "grant_id", "units", "amount", "currency",
    "received_on", "due_on", "transaction_id", "note", "created_at",
  ].map((c) => `\`${c}\``).join(", ");

  /* THE VIEW HAS TO GO FIRST. `transaction_allocations` reads `liquidations` for
     the equity claim, and SQLite refuses to DROP a table a view names — "error in
     view transaction_allocations: no such table". It holds no rows, so dropping
     and rebuilding it costs nothing, and `syncAllocationsView` below recreates it
     from the same source the app does rather than from a copy pasted here. */
  db.exec("DROP VIEW IF EXISTS `transaction_allocations`");

  db.pragma("foreign_keys = OFF");
  db.exec("BEGIN");
  try {
    db.exec(`
      CREATE TABLE \`liquidations_new\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`user_id\` text NOT NULL,
        \`grant_id\` integer NOT NULL,
        \`units\` real NOT NULL,
        \`amount\` real NOT NULL,
        \`currency\` text DEFAULT 'EUR' NOT NULL,
        \`received_on\` text,
        \`due_on\` text,
        \`transaction_id\` integer,
        \`note\` text,
        \`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
        FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (\`grant_id\`) REFERENCES \`grants\`(\`id\`) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (\`transaction_id\`) REFERENCES \`transactions\`(\`id\`) ON UPDATE no action ON DELETE set null
      );
      INSERT INTO \`liquidations_new\` (${COPIED}) SELECT ${COPIED} FROM \`liquidations\`;
      DROP TABLE \`liquidations\`;
      ALTER TABLE \`liquidations_new\` RENAME TO \`liquidations\`;
      CREATE INDEX \`liquidations_grant\` ON \`liquidations\` (\`user_id\`,\`grant_id\`);
      CREATE INDEX \`liquidations_transaction\` ON \`liquidations\` (\`user_id\`,\`transaction_id\`);
    `);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    console.error("\nThe rebuild failed and was rolled back. Nothing changed.");
    throw e;
  } finally {
    db.pragma("foreign_keys = ON");
    /* PUT BACK WHATEVER HAPPENS, including after a rollback. A database left
       without the view is one where every page that reports spending fails on the
       next query — the outage `allocations.ts` records at length. */
    syncAllocationsView(db);
  }
  /* AND THE REFERENCES STILL RESOLVE. A rebuild with foreign keys off can leave
     a row pointing at a grant that is not there; this is the check that says so
     rather than leaving it to be found by a page that fails to render. */
  const broken = db.pragma("foreign_key_check") as unknown[];
  if (broken.length) {
    console.error("\nFOREIGN KEYS BROKE. Restore the backup.", broken.slice(0, 5));
    process.exit(1);
  }
  console.log("  ~ liquidations.received_on is nullable (table rebuilt)");
  changed++;
}

proveNothingLost();
console.log(changed ? `\nDone. ${changed} change${changed === 1 ? "" : "s"}.` : "\nNothing to do.");
