#!/usr/bin/env tsx
/**
 * Give `categories.parent_id` the foreign key it was supposed to have, and the
 * sibling-scoped unique indexes that go with it.
 *
 *   npm run migrate:fk              # rehearses on a copy and reports
 *   npm run migrate:fk -- --apply   # does it, having backed up first
 *
 * WHAT WENT WRONG. `parent_id` arrived by `ALTER TABLE ADD COLUMN`, which is the
 * one column change SQLite performs without rewriting the table — and which
 * cannot carry a constraint. So the column landed and the foreign key did not.
 * The migration reported success and the row counts were unchanged, because
 * both were true.
 *
 * WHAT IT COST, both confirmed against a copy of the real database:
 *
 *   1. `ON DELETE SET NULL` was never there, so deleting a Parent category left
 *      its children pointing at a row that no longer exists. It is masked on
 *      screen — a child whose parent is absent renders as top level, which is
 *      the tree module's deliberate reading — so nothing looked wrong.
 *   2. `db:push` broke for the whole schema. drizzle-kit saw a column whose
 *      constraint did not match, decided to rebuild the table, and collided
 *      with indexes that already existed. It reads as a quarrel about indexes
 *      and is a quarrel about a column.
 *
 * AND WHY NEITHER WAS CAUGHT: the test database is built fresh from the schema,
 * so it has the foreign key. Fifteen hundred tests pass against a shape
 * production does not have. `npm run schema:check` is the answer to that, and
 * this script is the answer to this instance.
 *
 * THIS IS A TABLE REBUILD, which is the operation that once deleted every
 * transaction in this database and the reason `db-push.ts` exists. So it is
 * written the way that incident taught: rehearse on a copy, back up with
 * `VACUUM INTO` rather than `cp` because the database runs in WAL mode, compare
 * counts on the way out, and restore rather than leave a half-migrated file.
 */
import Database from "better-sqlite3";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

/* SINGLE quotes. SQLite reads a double-quoted token as an IDENTIFIER, so
   `VACUUM INTO "…/copy.db"` asks for a column by that name and fails with
   "no such column" — which reads like a schema problem and is a quoting one. */
const asSqlString = (x: string) => `'${x.replace(/'/g, "''")}'`;

const LIVE = process.env.KHIPU_DB ?? "./data/khipu.db";
const apply = process.argv.includes("--apply");

/** The table as `src/db/schema.ts` declares it, constraints included. */
const CREATE_NEW = `
CREATE TABLE categories_migrated (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  bucket text NOT NULL,
  parent_id text,
  sort_order integer DEFAULT 0 NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (parent_id) REFERENCES categories(id) ON UPDATE no action ON DELETE set null
)`;

const INDEXES = [
  'CREATE UNIQUE INDEX categories_user_root_slug ON categories (user_id, slug) ' +
    'WHERE "categories"."parent_id" IS NULL',
  'CREATE UNIQUE INDEX categories_user_parent_slug ON categories (user_id, parent_id, slug) ' +
    'WHERE "categories"."parent_id" IS NOT NULL',
  "CREATE INDEX categories_parent ON categories (parent_id)",
];

type Shape = { rows: number; fks: string[]; indexes: string[]; dangling: number };

function shapeOf(path: string): Shape {
  const db = new Database(path, { readonly: true });
  const rows = (db.prepare("SELECT COUNT(*) n FROM categories").get() as { n: number }).n;
  const fks = (db.prepare("PRAGMA foreign_key_list(categories)").all() as Array<{
    from: string; table: string; to: string; on_delete: string;
  }>).map((f) => `${f.from} -> ${f.table}.${f.to} ON DELETE ${f.on_delete}`).sort();
  const indexes = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'categories' AND sql IS NOT NULL",
  ).all() as Array<{ name: string }>).map((r) => r.name).sort();
  /* Children of a parent that no longer exists — what the missing cascade left
     behind. They are counted before and after so the repair can say whether it
     found any, rather than implying it did. */
  const dangling = (db.prepare(`
    SELECT COUNT(*) n FROM categories c
     WHERE c.parent_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM categories p WHERE p.id = c.parent_id)
  `).get() as { n: number }).n;
  db.close();
  return { rows, fks, indexes, dangling };
}

function report(label: string, s: Shape) {
  console.log(`  ${label}`);
  console.log(`    rows      ${s.rows}`);
  console.log(`    dangling  ${s.dangling}${s.dangling ? "  ← children of a deleted parent" : ""}`);
  console.log(`    fks       ${s.fks.length ? s.fks.join(" | ") : "none"}`);
  console.log(`    indexes   ${s.indexes.join(", ") || "none"}`);
}

/**
 * The rebuild itself.
 *
 * `foreign_keys` OFF for the swap, because the other tables' references to
 * `categories` would otherwise be violated the moment the old table is dropped.
 * `foreign_key_check` afterwards is what proves nothing was actually broken —
 * turning the enforcement off is not the same as not caring.
 *
 * DANGLING CHILDREN ARE REPAIRED, NOT CARRIED. A row pointing at a parent that
 * no longer exists is what the absent cascade left behind, and the new
 * constraint would refuse it. Setting it to null is what the cascade would have
 * done at the time, and what the screen has been showing all along.
 */
function rebuild(path: string) {
  const db = new Database(path);
  const indexesBefore = new Set((db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'categories' AND sql IS NOT NULL",
  ).all() as Array<{ name: string }>).map((r) => r.name));

  db.pragma("foreign_keys = OFF");
  db.exec("BEGIN");
  try {
    db.exec(`UPDATE categories SET parent_id = NULL
              WHERE parent_id IS NOT NULL
                AND parent_id NOT IN (SELECT id FROM categories)`);
    db.exec(CREATE_NEW);
    db.exec(`INSERT INTO categories_migrated
               (id, user_id, slug, name, bucket, parent_id, sort_order)
             SELECT id, user_id, slug, name, bucket, parent_id, sort_order FROM categories`);
    db.exec("DROP TABLE categories");
    db.exec("ALTER TABLE categories_migrated RENAME TO categories");
    for (const sql of INDEXES) db.exec(sql);

    /* CHECKED BEFORE THE COMMIT, WHICH IS THE ONLY MOMENT IT CAN STILL MATTER.
       This ran after it at first, so a failure threw on an already-durable
       rebuild — and the header promised a restore that did not exist anywhere
       in the file. Inside the transaction, a violation is a rollback.

       SCOPED TO THIS TABLE, because `foreign_key_check` with no argument walks
       the WHOLE database and would abort a correct migration over a pre-existing
       orphan somewhere unrelated — a `transactions.category_id` left over from
       the years without this constraint being the obvious candidate. What is
       under test here is what this rebuild did. */
    const violations = db.pragma("foreign_key_check(categories)") as unknown[];
    if (violations.length) {
      throw new Error(
        `foreign_key_check found ${violations.length} violation(s) in categories; rolled back`,
      );
    }

    /* AND THAT NOTHING WAS LOST ON THE WAY. `DROP TABLE` takes every index with
       it, and only the ones named in `INDEXES` come back. */
    const after = new Set((db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'categories' AND sql IS NOT NULL",
    ).all() as Array<{ name: string }>).map((r) => r.name));
    const lost = [...indexesBefore].filter((i) => !after.has(i) && i !== "categories_user_slug");
    if (lost.length) {
      throw new Error(`the rebuild would have dropped ${lost.join(", ")}; rolled back`);
    }

    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    db.close();
    throw e;
  }
  db.pragma("foreign_keys = ON");
  db.close();
}

/* ------------------------------- rehearse -------------------------------- */

if (!existsSync(LIVE)) {
  console.error(`${LIVE} does not exist.`);
  process.exit(1);
}

const before = shapeOf(LIVE);
console.log(`${LIVE}`);
report("before", before);

/* THE SAME STRING THE SUCCESS CHECK USES. This asked only whether SOME foreign
   key on `parent_id` existed, so one present with the wrong action would have
   been declared done and skipped — which is precisely the drift class
   `schema-check.ts` was written to catch, reintroduced in its sibling. */
const WANTED_FK = "parent_id -> categories.id ON DELETE SET NULL";

if (before.fks.includes(WANTED_FK)) {
  console.log("\nThe foreign key is already there. Nothing to do.");
  process.exit(0);
}
if (before.fks.some((f) => f.startsWith("parent_id"))) {
  console.log(`\nparent_id has a foreign key, but not the right one:\n  ${
    before.fks.filter((f) => f.startsWith("parent_id")).join("\n  ")}\n  wanted: ${WANTED_FK}`);
}

const REHEARSAL = ".tmp/migrate-fk-rehearsal.db";
mkdirSync(dirname(resolve(REHEARSAL)), { recursive: true });
for (const f of [REHEARSAL, `${REHEARSAL}-wal`, `${REHEARSAL}-shm`]) if (existsSync(f)) rmSync(f);

const src = new Database(resolve(LIVE), { readonly: true });
src.exec(`VACUUM INTO ${asSqlString(resolve(REHEARSAL))}`);
src.close();

console.log("\nRehearsing on a copy…");
rebuild(REHEARSAL);
const rehearsed = shapeOf(REHEARSAL);
report("after (on the copy)", rehearsed);

const ok = rehearsed.rows === before.rows
  && rehearsed.fks.includes(WANTED_FK)
  && rehearsed.dangling === 0
  && ["categories_parent", "categories_user_parent_slug", "categories_user_root_slug"]
    .every((i) => rehearsed.indexes.includes(i));

if (!ok) {
  console.error("\nThe rehearsal did not produce the expected shape. The real database is untouched.");
  process.exit(1);
}
console.log("\nRehearsal produced the expected shape, and kept every row.");

if (!apply) {
  console.log("Nothing was changed. Re-run with --apply.");
  process.exit(0);
}

/* -------------------------------- apply ---------------------------------- */

/* NOT KEYED ON THE ROW COUNT ALONE. That was the same name on every run, so a
   second attempt after a failed one overwrote the only copy of the state worth
   going back to. */
let BACKUP = `.tmp/khipu-before-fk-${before.rows}cats.db`;
for (let n = 2; existsSync(BACKUP); n++) BACKUP = `.tmp/khipu-before-fk-${before.rows}cats-${n}.db`;
const live = new Database(resolve(LIVE), { readonly: true });
live.exec(`VACUUM INTO ${asSqlString(resolve(BACKUP))}`);
live.close();
console.log(`\nBacked up to ${BACKUP} (VACUUM INTO, so the WAL is included).`);

try {
  rebuild(LIVE);
} catch (e) {
  /* The rebuild rolls itself back, so the file is the one that was there a
     moment ago — but the operator is owed the path either way, rather than a
     stack trace and a database of unknown standing. */
  console.error(`\nThe rebuild failed and rolled back: ${
    e instanceof Error ? e.message : String(e)}`);
  console.error(`${LIVE} should be unchanged. The backup is at ${BACKUP} if it is not.`);
  process.exit(1);
}
const after = shapeOf(LIVE);
report("after", after);

if (after.rows !== before.rows) {
  console.error(`\nROW COUNT CHANGED: ${before.rows} → ${after.rows}. Restore from ${BACKUP}.`);
  process.exit(1);
}
console.log("\nDone. Every row kept, and the foreign key is there.");
