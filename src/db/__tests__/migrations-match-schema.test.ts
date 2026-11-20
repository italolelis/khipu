import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { applyMigrations, migrationsIn, sqliteDriver } from "@/db/migrate";
import { diffShapes, shapeOf } from "@/db/sqlite-shape";

/* ---------------------------------------------------------------------------
   The chain and the declaration, which are two artifacts describing one thing.

   THEY DRIFT BY DEFAULT. A column added to `src/db/schema.ts` with no
   migration beside it used to pass everything: the unit suite built its
   database from the declaration, so it HAD the column, and production —
   built by the chain — did not. That is the `categories.parent_id` incident
   one level up, where a foreign key never landed in production and fifteen
   hundred tests passed against a shape production did not have.

   So the suite now builds its database from the CHAIN (`scripts/test-db.ts`),
   which closes the half where the migration is missing, and this file closes
   the other half: it applies the chain to an empty database, builds a second
   one from the declaration, and asserts the two shapes are identical.

   BOTH DIRECTIONS COUNT, unlike `schema:check`. There, an extra index in the
   real database is somebody's leftover and is reported as a remark. Here both
   databases were built from source milliseconds ago, so an object one has and
   the other lacks is a defect whichever way round it is.
--------------------------------------------------------------------------- */

const CHAIN = "migrations/sqlite";
const DIR = ".tmp/migrations-match";
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

/** `schema_migrations` is the applier's own bookkeeping, not schema. */
const BOOKKEEPING = new Set(["schema_migrations", "__drizzle_migrations"]);

let n = 0;
const scratch = () => join(DIR, `db-${n++}.db`);

/** An empty database with the chain in the given directory applied to it. */
async function migrated(chain = CHAIN): Promise<string> {
  const path = scratch();
  const db = new Database(path);
  db.pragma("foreign_keys = ON");
  await applyMigrations(sqliteDriver(db), migrationsIn(chain));
  db.close();
  return path;
}

/**
 * A database built from `src/db/schema.ts` instead.
 *
 * `drizzle-kit push` is a subprocess and costs most of a second, so it is
 * built once and shared. It is the same command `scripts/test-db.ts` used to
 * run for every suite before the chain took that job over.
 */
let declaredPath: string | undefined;
function declared(): string {
  if (declaredPath) return declaredPath;
  const path = scratch();
  execFileSync("npx", ["drizzle-kit", "push", "--force"], {
    stdio: "ignore",
    env: { ...process.env, KHIPU_DB: path, NODE_ENV: "development" },
  });
  declaredPath = path;
  return path;
}

const differences = (want: string, have: string) =>
  diffShapes(shapeOf(want), shapeOf(have)).filter((d) => !BOOKKEEPING.has(d.table));

/** The chain, copied somewhere writable so a test can edit one file of it. */
function chainCopy(): string {
  const dir = join(DIR, `chain-${n++}`);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(CHAIN)) copyFileSync(join(CHAIN, f), join(dir, f));
  return dir;
}

test("THE CHAIN BUILDS WHAT THE SCHEMA DECLARES, table for table and constraint for constraint", async () => {
  const found = differences(declared(), await migrated());

  assert.deepEqual(found, [],
    "the migration chain and src/db/schema.ts describe different databases:\n"
    + found.map((d) => `  ${d.table}: ${d.kind} ${d.what} ${d.detail}`).join("\n"));
});

test("and the chain reverses cleanly, leaving only the applier's own table behind", async () => {
  /* WITH FOREIGN KEYS ENFORCED, because the down file's own header says the
     drop ORDER is its correctness condition: SQLite has no `CASCADE`, so
     `DROP TABLE` runs an implicit `DELETE FROM` that a foreign key can refuse.

     WHAT THIS STILL DOES NOT PROVE, and the honest note matters more than the
     pragma: the database is empty, and an implicit delete of no rows violates
     nothing. So a fully reversed drop order would pass here too. Proving the
     order needs a populated database, which is khipu-private#141's data migration — this
     asserts the weaker property it can actually check, that nothing is left
     behind. */
  const path = scratch();
  const db = new Database(path);
  db.pragma("foreign_keys = ON");
  const migrations = migrationsIn(CHAIN);
  await applyMigrations(sqliteDriver(db), migrations);
  await applyMigrations(sqliteDriver(db), migrations, { to: 0 });

  const left = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'",
  ).all() as Array<{ name: string }>).map((r) => r.name);
  db.close();

  assert.deepEqual(left, ["schema_migrations"],
    `the down migrations left objects behind: ${left.join(", ")}`);
});

test("A MIGRATION EDITED TO DISAGREE WITH THE SCHEMA FAILS THE CHECK — the acceptance criterion", async () => {
  /* The failure this whole file exists for, injected. Dropping one column from
     the chain is what "somebody changed the declaration and forgot the
     migration" looks like from this side. */
  const chain = chainCopy();
  const file = readdirSync(chain).find((f) => f.endsWith(".up.sql"))!;
  const sql = readFileSync(join(chain, file), "utf8");

  /* The column's own declaration line, backtick-quoted as drizzle-kit emits
     it. A column NO VIEW READS: this used to be `transfer_peer_account_id`,
     which `transaction_allocations` mentions, and that only worked while no
     later step dropped a column. SQLite does not validate a view at `CREATE
     VIEW`, but `ALTER TABLE … DROP COLUMN` re-checks every view in the schema,
     so once 000018 dropped two `meta` columns the broken view failed the chain
     at that step and the drift check never ran. A column outside every view
     keeps the edit reaching the check as a missing column, not a SQL error. */
  const removed = sql.replace(/^[ \t]*`tax_notes`[^\n]*\n/m, "");
  assert.notEqual(removed, sql, "the column this test edits is no longer in the baseline");
  writeFileSync(join(chain, file), removed);

  const found = differences(declared(), await migrated(chain));

  assert.ok(found.length > 0, "a column removed from the chain was not reported");
  assert.ok(found.some((d) => d.detail.includes("tax_notes")),
    `the difference reported was not the edited column: ${JSON.stringify(found)}`);
});

test("and so does one that adds a column the schema never declared, since drift runs both ways", async () => {
  const chain = chainCopy();
  const file = readdirSync(chain).find((f) => f.endsWith(".up.sql"))!;
  const sql = readFileSync(join(chain, file), "utf8");
  writeFileSync(join(chain, file), `${sql}\nALTER TABLE transactions ADD COLUMN smuggled TEXT;\n`);

  const found = differences(declared(), await migrated(chain));

  assert.ok(found.some((d) => d.kind === "extra" && d.detail.includes("smuggled")),
    `a column the chain creates and the schema does not declare was not reported: ${JSON.stringify(found)}`);
});

test("A BROKEN MIGRATION FAILS THE SUITE, rather than producing a half-built database", async () => {
  const chain = chainCopy();
  const file = readdirSync(chain).find((f) => f.endsWith(".up.sql"))!;
  writeFileSync(join(chain, file),
    `${readFileSync(join(chain, file), "utf8")}\nCREATE TABLE ( this is not sql;\n`);

  await assert.rejects(() => migrated(chain), /this is not sql|syntax error|CREATE TABLE/i);
});

test("the view the app reads is in the chain, so a migrated database can answer a spending query", async () => {
  /* `transaction_allocations` is a view and every spending figure reads it. It
     was created at connection time on SQLite and had no migration at all, so a
     database built by the chain alone would have failed every one of those
     queries with "no such table". */
  const db = new Database(await migrated(), { readonly: true });
  const view = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
  ).get();
  db.close();

  assert.ok(view, "the chain does not create the transaction_allocations view");
});

test("and it is the CURRENT view, recognised by the marker `allocations.ts` stamps into it", async () => {
  /* Asked the way the application asks it. `syncAllocationsView` recognises a
     stale view by a sha256 of its own body in a comment; a chain that created
     an older body would leave every connection replacing the view on startup,
     which is the churn that machinery exists to avoid. */
  const { ALLOCATIONS_MARKER } = await import("@/db/allocations");
  const db = new Database(await migrated(), { readonly: true });
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
  ).get() as { sql: string } | undefined;
  db.close();

  assert.ok(row?.sql.includes(ALLOCATIONS_MARKER),
    "the view in the chain is not the one allocations.ts would build, so every "
    + "connection will replace it on startup");
});

test("the chain is the only source of the test store, so `db:push` cannot be how it is built", () => {
  /* An acceptance criterion asserted over the script rather than by running
     it: "the test store is built by applying migrations, not by a schema
     push". The failure mode is a revert — somebody restores the one-line
     `drizzle-kit push` because it is faster — and then a broken migration
     stops failing the suite, which is the property the criterion is really
     about. */
  /* Comments stripped first. The script's own header explains at length why a
     `drizzle-kit push` is no longer how this is built, and the first version of
     this assertion read that explanation as the thing it was looking for —
     exactly the trap the transaction check in `migrate.ts` fell into. */
  const script = readFileSync("scripts/test-db.ts", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ");

  assert.match(script, /applyMigrations/,
    "scripts/test-db.ts no longer builds the test store from the migration chain");
  assert.doesNotMatch(script, /drizzle-kit\s+push|db:push/,
    "scripts/test-db.ts is back to building the test store with a schema push");
});

test.after(() => {
  if (existsSync(DIR)) rmSync(DIR, { recursive: true, force: true });
});
