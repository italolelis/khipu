/* ---------------------------------------------------------------------------
   Add the subscriptions tables by hand, because the tool would delete the data.

   `npm run db:push` rehearsed this migration on a copy and reported:

       THE MIGRATION LOSES DATA.
       transactions: 12593 → 0

   That is not a bug in the rehearsal — it is the same failure that once
   destroyed every transaction in the live database. SQLite cannot always add a
   column in place, so drizzle-kit recreates the table, and a recreate that does
   not carry the rows across exits 0 and prints "Changes applied".

   ALTER TABLE ADD COLUMN never recreates a table, so it cannot lose rows. The
   restriction is that the new column may not be UNIQUE or a PRIMARY KEY, and a
   column with a REFERENCES clause must default to NULL — both of which these
   satisfy. The two new TABLES carry no existing data, so creating them is safe
   whatever happens.

   The DDL below is not hand-typed. It was taken from `drizzle-kit push` run
   against an EMPTY throwaway database and copied verbatim, so it cannot drift
   from what the ORM will issue queries against. Regenerate it the same way if
   the schema changes:

       KHIPU_DB=.tmp/ref.db npx drizzle-kit push --force
       sqlite3 .tmp/ref.db ".schema subscriptions"

   Idempotent: every statement is guarded, so running it twice is a no-op rather
   than an error. Run with `npx tsx scripts/migrate-subscriptions.ts`.
--------------------------------------------------------------------------- */
import Database from "better-sqlite3";
import { existsSync } from "node:fs";

const path = process.env.KHIPU_DB ?? "data/khipu.db";
if (!existsSync(path)) {
  console.error(`No database at ${path}.`);
  process.exit(1);
}

const db = new Database(path);
db.pragma("foreign_keys = OFF");

const tableExists = (name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;

const columnExists = (table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some((c) => c.name === column);

/** Rows per table, so a shrink is caught rather than discovered later. */
function counts(): Record<string, number> {
  const tables = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  ).all() as Array<{ name: string }>).map((t) => t.name);
  const out: Record<string, number> = {};
  for (const t of tables) {
    out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
  }
  return out;
}

const before = counts();
const total = Object.values(before).reduce((a, b) => a + b, 0);
console.log(`${path}: ${Object.keys(before).length} tables, ${total.toLocaleString()} rows.`);

/* VACUUM INTO, never `cp`. The database runs in WAL mode, so a file copy
   silently omits whatever has not been checkpointed — three backups taken with
   `cp` during the original incident were each several hundred rows short, which
   was discovered while trying to restore from them. */
const backup = `${path}.before-subscriptions.${new Date().toISOString().slice(0, 10)}`;
if (!existsSync(backup)) {
  db.prepare("VACUUM INTO ?").run(backup);
  console.log(`Backed up to ${backup}`);
} else {
  console.log(`Backup already exists at ${backup}, keeping it.`);
}

const SUBSCRIPTIONS = `
CREATE TABLE \`subscriptions\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`user_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`match_key\` text,
	\`kind\` text DEFAULT 'subscription' NOT NULL,
	\`status\` text DEFAULT 'active' NOT NULL,
	\`category_id\` text,
	\`account_id\` text,
	\`amount\` real,
	\`currency\` text DEFAULT 'EUR' NOT NULL,
	\`cycle\` text DEFAULT 'monthly' NOT NULL,
	\`anchor_on\` text,
	\`started_on\` text,
	\`ended_on\` text,
	\`notice_days\` integer DEFAULT 0 NOT NULL,
	\`min_term_months\` integer,
	\`cancel_at_term_only\` integer DEFAULT false NOT NULL,
	\`trial_ends_on\` text,
	\`trial_amount\` real,
	\`annual_price\` real,
	\`cancel_url\` text,
	\`reference\` text,
	\`provider_contact\` text,
	\`domain\` text,
	\`note\` text,
	\`created_at\` integer DEFAULT (unixepoch()) NOT NULL,
	\`updated_at\` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`category_id\`) REFERENCES \`categories\`(\`id\`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (\`account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE set null
)`;

const LOGOS = `
CREATE TABLE \`logos\` (
	\`domain\` text PRIMARY KEY NOT NULL,
	\`data\` text,
	\`content_type\` text,
	\`fetched_at\` integer,
	\`failed_at\` integer,
	\`failure\` text
)`;

const applied: string[] = [];

db.transaction(() => {
  if (!tableExists("subscriptions")) {
    db.exec(SUBSCRIPTIONS);
    db.exec("CREATE UNIQUE INDEX `subscriptions_user_match` ON `subscriptions` (`user_id`,`match_key`)");
    db.exec("CREATE INDEX `subscriptions_user_status` ON `subscriptions` (`user_id`,`status`)");
    applied.push("created subscriptions");
  }
  if (!tableExists("logos")) {
    db.exec(LOGOS);
    applied.push("created logos");
  }

  /* IN PLACE. This is the whole reason the script exists: adding these two
     columns is what drizzle-kit turns into a table recreate. */
  if (!columnExists("transactions", "subscription_id")) {
    db.exec(
      "ALTER TABLE `transactions` ADD COLUMN `subscription_id` integer REFERENCES `subscriptions`(`id`) ON DELETE set null",
    );
    applied.push("transactions.subscription_id");
  }
  if (!columnExists("transactions", "subscription_locked")) {
    db.exec(
      "ALTER TABLE `transactions` ADD COLUMN `subscription_locked` integer DEFAULT false NOT NULL",
    );
    applied.push("transactions.subscription_locked");
  }
  db.exec("CREATE INDEX IF NOT EXISTS `tx_subscription` ON `transactions` (`subscription_id`)");

  // Provenance for researched contract terms. Added after the table shipped, so
  // it is an ALTER rather than part of the CREATE above.
  if (tableExists("subscriptions") && !columnExists("subscriptions", "terms_source")) {
    db.exec("ALTER TABLE `subscriptions` ADD COLUMN `terms_source` text DEFAULT 'you' NOT NULL");
    db.exec("ALTER TABLE `subscriptions` ADD COLUMN `terms_note` text");
    applied.push("subscriptions.terms_source");
  }

  // What happens after the minimum term. Defaults to `monthly`, which is both
  // the German legal default since 2022 and the commonest case elsewhere.
  if (tableExists("subscriptions") && !columnExists("subscriptions", "rollover")) {
    db.exec("ALTER TABLE `subscriptions` ADD COLUMN `rollover` text DEFAULT 'monthly' NOT NULL");
    applied.push("subscriptions.rollover");
  }
})();

const after = counts();
const shrunk = Object.entries(before).filter(([t, n]) => (after[t] ?? 0) < n);
if (shrunk.length) {
  console.error("\nA TABLE SHRANK. Restore from the backup above before doing anything else.");
  for (const [t, n] of shrunk) console.error(`  ${t}: ${n} → ${after[t]}`);
  process.exit(1);
}

db.pragma("foreign_keys = ON");
const check = db.prepare("PRAGMA foreign_key_check").all();
if (check.length) {
  console.error("\nForeign key check failed:", check.slice(0, 5));
  process.exit(1);
}

console.log(applied.length ? `\nApplied: ${applied.join(", ")}` : "\nNothing to do.");
console.log(`Rows unchanged: ${Object.values(after).reduce((a, b) => a + b, 0).toLocaleString()}.`);
