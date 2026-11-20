#!/usr/bin/env tsx
/* ---------------------------------------------------------------------------
   Two columns on `property_costs`, and the allocations view rebuilt with the
   claim. By hand, because `db:push` recreates tables to change them.

   WHY NOT `db:push`. A recreate that does not carry the rows across exits 0 and
   prints "Changes applied". That has already destroyed every transaction in
   this database once. Nothing here recreates anything: two ALTER TABLE ADD
   COLUMN statements, which SQLite performs in place and which therefore cannot
   lose a row, and one DROP VIEW / CREATE VIEW, which touches no data at all.

   WHAT IS BEING ADDED, AND WHY.

     property_costs.due_on   A Committed cost — invoiced or contractually due
                             but unpaid — had only `paid_on`, which is null on
                             exactly the rows that need a date. So it had no
                             date to be an Expectation on, and the cashflow
                             forecast could not carry it. Incurred is `paid_on`
                             set; Committed is `paid_on` null and `due_on` set.
                             No status column: two dates already say it, and a
                             third source of truth for one fact drifts.

     property_costs.split_id In Germany one notary invoice bills the purchase
                             deed and registering the lender's charge on the
                             same piece of paper — one Transaction carrying an
                             Acquisition cost and a Financing cost, whose
                             treatments are opposite. A cost may now point at a
                             single split, so the claim lands per allocation and
                             any remainder that was never a property cost stays
                             in ordinary spending.

   THE COLUMNS LAND AT THE END OF THE TABLE, not in schema order — ALTER TABLE
   ADD COLUMN appends. That is fine and is checked: drizzle matches columns by
   name, and a rehearsed `drizzle-kit push` against the migrated shape reports
   nothing to do. Reordering would mean a recreate, which is the one thing this
   script exists to avoid.

   The DDL is not hand-typed. It came from `drizzle-kit push` against an EMPTY
   throwaway database, so it cannot drift from what the ORM issues queries
   against. Regenerate it the same way:

       KHIPU_DB=.tmp/ref.db npx drizzle-kit push --force
       sqlite3 .tmp/ref.db ".schema property_costs"

   Idempotent. Run it twice and the second run does nothing.

       npx tsx scripts/migrate-property-claim.ts

   Rehearse first, always:

       sqlite3 data/khipu.db "VACUUM INTO '.tmp/rehearse.db'"
       KHIPU_DB=.tmp/rehearse.db npx tsx scripts/migrate-property-claim.ts
--------------------------------------------------------------------------- */
import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { PROPERTY_CLAIM, syncAllocationsView } from "../src/db/allocations";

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

/* A CENSUS BEFORE AND AFTER. The failure this guards against is silent: a
   migration that empties a table still exits 0.

   EVERY TABLE, ENUMERATED — not a list typed out here. A hardcoded watch list
   is a list somebody has to remember to extend, and the tables most likely to
   be forgotten are the ones nobody thinks about: `users`, `fx_rates`,
   `ai_calls`. Losing one of those would go unreported by a census that was
   never told to look. `scripts/db-push.ts` already counts this way. */
const census = () => Object.fromEntries(
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>).map((r) => [r.name, count(r.name)]),
);
const before = census();

/** Compare and stop. Called before every exit that follows a write. */
function proveNothingLost() {
  const after = census();
  const lost = Object.entries(before).filter(([t, n]) => (after[t] ?? -1) < n);
  if (!lost.length) return after;
  console.error("\nROWS WERE LOST. Restore the backup.");
  for (const [t, n] of lost) {
    console.error(`  ${t}: ${n} → ${after[t] ?? "TABLE GONE"}`);
  }
  process.exit(1);
}

/* VACUUM INTO, never a file copy. The database runs in WAL mode, so the .db
   file on its own is not a consistent snapshot — the most recent writes live in
   the -wal sidecar, and three backups taken with `cp` during the incident above
   were each several hundred rows short. Skipped when KHIPU_DB is set, because
   that is already a rehearsal on a copy.

   TIMESTAMPED, BECAUSE `VACUUM INTO` REFUSES AN EXISTING FILE. A name built
   from something stable — the row count, say — collides with itself on the
   second run and throws "output file already exists" before the migration has
   done anything. That is not the no-op a re-run is supposed to be, and it fails
   in the one place that must stay boring. */
if (!process.env.KHIPU_DB) {
  mkdirSync(".tmp", { recursive: true });
  const backup = `.tmp/khipu-before-property-claim-${Date.now()}.db`;
  db.prepare("VACUUM INTO ?").run(backup);
  console.log(`Backup: ${backup}`);
}

if (!tableExists("property_costs")) {
  console.error(
    "No `property_costs` table. Run scripts/migrate-property.ts first — this\n"
    + "migration adds columns to what that one creates.",
  );
  process.exit(1);
}

/* ---- 1. The two columns ------------------------------------------------- */
const COLUMNS: Array<[string, string, string]> = [
  ["property_costs", "due_on", "ALTER TABLE `property_costs` ADD COLUMN `due_on` text"],
  ["property_costs", "split_id",
    "ALTER TABLE `property_costs` ADD COLUMN `split_id` integer REFERENCES `transaction_splits`(`id`) ON DELETE set null"],
];

let added = 0;
for (const [table, column, ddl] of COLUMNS) {
  if (hasColumn(table, column)) { console.log(`  = ${table}.${column} already there`); continue; }
  db.exec(ddl);
  console.log(`  + ${table}.${column}`);
  added++;
}

/* PROVED HERE, not at the end. The ALTERs above are the only step that touches
   a table, and every exit after them — including the view step's failure exit —
   must be able to say nothing was lost. Checking last means the one path that
   reports trouble is the one that never checked. */
proveNothingLost();

/* ---- 2. The view -------------------------------------------------------- */
/* `CREATE VIEW IF NOT EXISTS` would be idempotent in the useless direction here
   — it succeeds against the previous view, changes nothing, and leaves a view
   with no claim on it. The sync routine recognises a stale one by the marker
   comment in its body and replaces it. */
const view = syncAllocationsView(db);
console.log({
  created: "  + transaction_allocations (was missing)",
  rebuilt: "  ~ transaction_allocations rebuilt with the claim",
  current: "  = transaction_allocations already current",
  waiting: "  ! transaction_allocations NOT built — a table it reads is missing",
}[view]);

if (view === "waiting") {
  console.error("\nThe view reads tables that do not exist. Run the earlier migrations first.");
  process.exit(1);
}

/* ---- 3. Report ----------------------------------------------------------- */
const after = proveNothingLost();

/* The claim is derived, so it should read as null everywhere until a cost,
   instalment or loan event names a transaction. Anything else here means the
   view is claiming rows nobody asked it to, which would silently remove real
   spending from the run rate the moment ticket 07 lands. */
const claimed = (db.prepare(
  // The kind is named rather than merely tested for null, so the count keeps
  // meaning what the sentence above says: claims a PROPERTY made. Another kind
  // counted here would read as a property claiming rows nobody asked it to.
  `SELECT COUNT(*) n FROM transaction_allocations WHERE claimed_by_kind = '${PROPERTY_CLAIM}'`,
).get() as { n: number }).n;

console.log(`\n${added} column(s) added. ${claimed} allocation(s) currently claimed.`);
for (const [t, n] of Object.entries(after)) if (n) console.log(`  ${t.padEnd(22)}${n}`);
