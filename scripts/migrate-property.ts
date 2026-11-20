/* ---------------------------------------------------------------------------
   Replace `real_estate` and `liabilities` with the property tables, by hand.

   WHY NOT `db:push`. Because the tool recreates tables to change them, and a
   recreate that does not carry the rows across exits 0 and prints "Changes
   applied". That has already destroyed every transaction in this database once.
   Nothing here recreates anything: seven CREATE TABLE statements for tables that
   do not exist yet, and two DROPs that are REFUSED unless the tables are empty.

   The DDL below is not hand-typed. It came from `drizzle-kit push` against an
   EMPTY throwaway database and was copied verbatim, so it cannot drift from
   what the ORM issues queries against. Regenerate it the same way:

       KHIPU_DB=.tmp/ref.db npx drizzle-kit push --force
       sqlite3 .tmp/ref.db ".schema properties"

   WHAT IS BEING DROPPED, AND WHY IT IS SAFE. `real_estate` stored `irr`,
   `monthly_cashflow`, `current_value` and a single `debt` figure; `liabilities`
   stored a `principal` that never fell. Every one of those is derived, and
   `netWorth` summing the original principal meant a reader five years into a
   mortgage saw a debt that had not moved since the day they signed. Neither
   table could hold two lenders, an acquisition cost or a property still being
   built — so there is nothing to migrate INTO the new shape, only rows to
   preserve if any exist. If any do, this script stops and says so rather than
   guessing what they meant.

   Idempotent. Run it twice and the second run does nothing.

       npx tsx scripts/migrate-property.ts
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
  tableExists(name) ? (db.prepare(`SELECT COUNT(*) n FROM ${name}`).get() as { n: number }).n : 0;

/* A CENSUS BEFORE AND AFTER. The failure this guards against is silent: a
   migration that empties a table still exits 0. Every count is compared at the
   end and a single mismatch fails the run. */
const WATCH = [
  "transactions", "accounts", "categories", "rules", "periods", "period_lines",
  "holdings", "securities", "prices", "balances", "imports", "subscriptions",
  "transaction_splits", "pensions", "goals", "one_offs", "budgets",
];
const before = Object.fromEntries(WATCH.map((t) => [t, count(t)]));

/* VACUUM INTO, never a file copy. The database runs in WAL mode, so the .db
   file on its own is not a consistent snapshot — the most recent writes live in
   the -wal sidecar. */
if (!process.env.KHIPU_DB) {
  mkdirSync(".tmp", { recursive: true });
  const backup = `.tmp/khipu-before-property-${Date.now()}.db`;
  db.prepare("VACUUM INTO ?").run(backup);
  console.log(`Backup: ${backup}`);
}

const DDL: Array<[string, string]> = [
  ["properties", `CREATE TABLE \`properties\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`address\` text,
	\`country_code\` text,
	\`region\` text,
	\`use\` text DEFAULT 'investment' NOT NULL,
	\`area_sqm\` real,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`contract_date\` text,
	\`completion_date\` text,
	\`handover_date\` text,
	\`sold_date\` text,
	\`sold_price\` real,
	\`purchase_price\` real,
	\`land_share_pct\` real,
	\`land_share_source\` text,
	\`note\` text,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`],
  ["property_costs", `CREATE TABLE \`property_costs\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`property_id\` integer NOT NULL,
	\`kind\` text NOT NULL,
	\`amount\` real NOT NULL,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`paid_on\` text,
	\`transaction_id\` integer,
	\`note\` text,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`property_id\`) REFERENCES \`properties\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`transaction_id\`) REFERENCES \`transactions\`(\`id\`) ON UPDATE no action ON DELETE set null
)`],
  ["loans", `CREATE TABLE \`loans\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`property_id\` integer,
	\`name\` text NOT NULL,
	\`lender\` text,
	\`reference\` text,
	\`principal\` real NOT NULL,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`annual_rate\` real DEFAULT 0 NOT NULL,
	\`method\` text DEFAULT 'annuity' NOT NULL,
	\`term_months\` integer,
	\`first_payment_on\` text,
	\`interest_only_months\` integer DEFAULT 0 NOT NULL,
	\`fixed_until\` text,
	\`commitment_rate\` real,
	\`commitment_free_until\` text,
	\`monthly_fees\` real,
	\`overpay_allowance_pct\` real,
	\`index_code\` text,
	\`index_lag_months\` integer DEFAULT 0 NOT NULL,
	\`status\` text DEFAULT 'active' NOT NULL,
	\`note\` text,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`property_id\`) REFERENCES \`properties\`(\`id\`) ON UPDATE no action ON DELETE set null
)`],
  ["loan_events", `CREATE TABLE \`loan_events\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`loan_id\` integer NOT NULL,
	\`kind\` text NOT NULL,
	\`date\` text NOT NULL,
	\`amount\` real NOT NULL,
	\`transaction_id\` integer,
	\`note\` text,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`loan_id\`) REFERENCES \`loans\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`transaction_id\`) REFERENCES \`transactions\`(\`id\`) ON UPDATE no action ON DELETE set null
)`],
  ["property_instalments", `CREATE TABLE \`property_instalments\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`property_id\` integer NOT NULL,
	\`kind\` text DEFAULT 'instalment' NOT NULL,
	\`due_on\` text NOT NULL,
	\`base_amount\` real NOT NULL,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`index_code\` text,
	\`index_lag_months\` integer DEFAULT 0 NOT NULL,
	\`paid_on\` text,
	\`paid_amount\` real,
	\`transaction_id\` integer,
	\`note\` text,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`property_id\`) REFERENCES \`properties\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`transaction_id\`) REFERENCES \`transactions\`(\`id\`) ON UPDATE no action ON DELETE set null
)`],
  ["property_valuations", `CREATE TABLE \`property_valuations\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`property_id\` integer NOT NULL,
	\`value\` real NOT NULL,
	\`low\` real,
	\`high\` real,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`as_of\` text NOT NULL,
	\`method\` text NOT NULL,
	\`source\` text,
	\`url\` text,
	\`confidence\` text,
	\`basis\` text,
	\`use_for_net_worth\` integer DEFAULT false NOT NULL,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`property_id\`) REFERENCES \`properties\`(\`id\`) ON UPDATE no action ON DELETE cascade
)`],
  ["price_index", `CREATE TABLE \`price_index\` (
	\`code\` text NOT NULL,
	\`month\` text NOT NULL,
	\`value\` real NOT NULL,
	PRIMARY KEY(\`code\`, \`month\`)
)`],
];

let created = 0;
for (const [name, ddl] of DDL) {
  if (tableExists(name)) { console.log(`  = ${name} already exists`); continue; }
  db.exec(ddl);
  console.log(`  + ${name}`);
  created++;
}

/* COLUMNS THAT TURNED OUT TO BE DERIVED. `properties.status` said
   building/held/sold, all of which the dates already imply; `property_costs.purpose`
   said capitalise-or-expense, which the kind already decides. Both were two
   sources of truth for one fact, and both are dropped in place — ALTER TABLE
   DROP COLUMN does not recreate the table, so it cannot lose rows. Guarded, so
   a second run is a no-op. */
for (const [table, column] of [["properties", "status"], ["property_costs", "purpose"]]) {
  if (!tableExists(table!)) continue;
  const has = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some((c) => c.name === column);
  if (!has) { console.log(`  = ${table}.${column} already gone`); continue; }
  db.exec(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\``);
  console.log(`  − ${table}.${column} (derived, not stored)`);
}

/* THE DROPS ARE CONDITIONAL. Both tables are expected to be empty — the shape
   they held could not express a real purchase, so nothing was ever entered. If
   a row does exist, stop: the fields do not map (one `debt` column against many
   lenders; a `principal` that never fell against a derived balance) and a
   silent best-effort translation would invent a purchase. */
for (const legacy of ["real_estate", "liabilities"]) {
  if (!tableExists(legacy)) { console.log(`  = ${legacy} already gone`); continue; }
  const n = count(legacy);
  if (n > 0) {
    console.error(
      `\nREFUSING TO DROP ${legacy}: it holds ${n} row(s).\n`
      + "Those fields do not map onto the new tables — a single `debt` column\n"
      + "cannot become one row per lender, and a stored `principal` cannot\n"
      + "become a derived balance without knowing the term and the rate.\n"
      + "Re-enter them as properties and loans, then re-run this script.",
    );
    process.exit(1);
  }
  db.exec(`DROP TABLE \`${legacy}\``);
  console.log(`  − ${legacy} (was empty)`);
}

const after = Object.fromEntries(WATCH.map((t) => [t, count(t)]));
const lost = WATCH.filter((t) => after[t]! < before[t]!);
if (lost.length) {
  console.error("\nROWS WERE LOST. Restore the backup.");
  for (const t of lost) console.error(`  ${t}: ${before[t]} → ${after[t]}`);
  process.exit(1);
}

console.log(`\n${created} table(s) created. Every other table unchanged:`);
for (const t of WATCH) if (before[t]) console.log(`  ${t.padEnd(20)}${before[t]}`);
