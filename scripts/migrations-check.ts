#!/usr/bin/env tsx
/**
 * The migration chain, applied to an empty database, against what the schema says.
 *
 *   npm run migrations:check
 *
 * WHY THIS EXISTS SEPARATELY FROM `schema:check`. That one asks whether the
 * REAL database is what `src/db/schema.ts` declares, and it exists because a
 * foreign key added by `ALTER TABLE ADD COLUMN` silently failed to land. This
 * asks a different question with the same machinery: whether the CHAIN and the
 * DECLARATION still describe the same database.
 *
 * They can drift the moment they are two artifacts. A column added to
 * `schema.ts` with no migration passes every unit test — the suite used to
 * build its database from the declaration, so it HAD the column — and then
 * fails in production, where the database was built by the chain. That is the
 * same shape as the `parent_id` incident one level up: fifteen hundred tests
 * passing against a schema production does not have.
 *
 * BOTH DIRECTIONS COUNT HERE, which is where this parts company with
 * `schema:check`. There, an extra index in the live database is usually
 * somebody's leftover and is reported as a remark. Here both sides were built
 * from source seconds ago by this script, so an object the chain creates and
 * the declaration does not is exactly as much of a defect as the reverse.
 *
 * IT TOUCHES NOTHING REAL. Two throwaway databases under `.tmp/`, both deleted
 * and rebuilt on every run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { applyMigrations, migrationsIn, sqliteDriver } from "../src/db/migrate";
import { diffShapes, groupByTable, shapeOf } from "../src/db/sqlite-shape";

const MIGRATED = ".tmp/migrations-check-chain.db";
const DECLARED = ".tmp/migrations-check-schema.db";
const CHAIN = "migrations/sqlite";

/** `schema_migrations` is the applier's bookkeeping, not schema. */
const BOOKKEEPING = new Set(["schema_migrations", "__drizzle_migrations"]);

function scratch(path: string) {
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) rmSync(f);
}

mkdirSync(".tmp", { recursive: true });
scratch(MIGRATED);
scratch(DECLARED);

/* ---- 1. What the chain builds ------------------------------------------- */
const migrations = migrationsIn(CHAIN);
const db = new Database(MIGRATED);
db.pragma("foreign_keys = ON");
const applied = await applyMigrations(sqliteDriver(db), migrations);
db.close();

/* Each name as it is applied, because a failed deploy should be legible from
   the log alone. */
for (const m of applied) console.log(`  applied ${m.name}`);
console.log(`${applied.length} migration${applied.length === 1 ? "" : "s"} applied.\n`);

/* ---- 2. What the declaration builds ------------------------------------- */
execFileSync("npx", ["drizzle-kit", "push", "--force"], {
  stdio: "ignore",
  env: { ...process.env, KHIPU_DB: DECLARED, NODE_ENV: "development" },
});

/* ---- 3. The comparison -------------------------------------------------- */
const declared = shapeOf(DECLARED);
const migrated = shapeOf(MIGRATED);

console.log(`${CHAIN} vs src/db/schema.ts\n`);

const differences = diffShapes(declared, migrated)
  .filter((d) => !BOOKKEEPING.has(d.table));

/* Formatted here rather than through `formatShapeDifferences`, and only
   because the wording differs: that one renders an extra object as `?`, a
   remark, which is right when reading a database people have touched by hand
   and wrong here. Both directions are failures when both sides were built from
   source seconds ago. The GROUPING is shared. */
for (const [table, list] of groupByTable(differences)) {
  console.log(`  ${table}`);
  for (const d of list) {
    const side = d.kind === "missing" ? "the chain never creates" : "the chain creates, and the schema does not declare";
    console.log(d.what === "table"
      ? `    ✗ table: ${side}`
      : `    ✗ ${d.what}: ${side}  ${d.detail}`);
  }
}

if (differences.length === 0) {
  console.log("  everything matches.");
} else {
  console.log(
    `\n${differences.length} difference${differences.length === 1 ? "" : "s"}. `
    + "A schema change needs a migration as well as a declaration; the suite builds "
    + "its database from the chain, so this is the check that says which half is missing.",
  );
}

scratch(MIGRATED);
scratch(DECLARED);
process.exit(differences.length === 0 ? 0 : 1);
