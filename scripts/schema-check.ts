#!/usr/bin/env tsx
/**
 * What the real database actually is, against what `src/db/schema.ts` says.
 *
 *   npm run schema:check
 *
 * WHY THIS EXISTS, and it is not hypothetical. `categories.parent_id` was added
 * by `ALTER TABLE ADD COLUMN` — the one column change SQLite makes without
 * rewriting the table, and the one that cannot carry a constraint. The column
 * landed; its foreign key did not. The migration reported success and the row
 * counts were unchanged, because both of those were true.
 *
 * NOTHING CAUGHT IT FOR AN ENTIRE FEATURE. The unit tests build their database
 * fresh from the schema, so it HAS the foreign key: fifteen hundred tests
 * passing against a shape production does not have. On screen it was masked too
 * — a child whose parent is missing renders as top level, which is the tree
 * module's deliberate reading, so a deleted parent left dangling children that
 * looked exactly like promoted ones. The first symptom was `db:push` refusing
 * to run at all, several days later, complaining about an index.
 *
 * SO THE COMPARISON IS THE POINT, not any one of its findings. This builds a
 * throwaway database from the schema and diffs the two: columns, indexes, and
 * foreign keys with their actions. Anything the schema says and the database
 * does not have is a place a future `ADD COLUMN` quietly dropped something.
 *
 * IT READS THE REAL DATABASE AND WRITES NOTHING TO IT.
 */
import Database from "better-sqlite3";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { ALLOCATIONS_MARKER } from "../src/db/allocations";
import { diffShapes, formatShapeDifferences, groupByTable, shapeOf } from "../src/db/sqlite-shape";

const LIVE = process.env.KHIPU_DB ?? "./data/khipu.db";
const REFERENCE = ".tmp/schema-reference.db";

/**
 * The view the application maintains, and whether it is the current one.
 *
 * NOT AN AFTERTHOUGHT: `transaction_allocations` is a view, and every spending
 * figure in this app reads it. It is also the object `db-push.ts` must drop
 * before drizzle-kit can introspect at all — so it is precisely the thing that
 * gets dropped, rebuilt, and quietly left as an older version of itself.
 *
 * ASKED THE WAY THE APPLICATION ASKS IT. `allocations.ts` stamps a sha256 of
 * the view's own body into a comment inside the CREATE statement, which SQLite
 * preserves verbatim — so "is this the current view" is a substring test
 * against that marker, and a stale one is recognisable without parsing SQL.
 * The first version of this check asked whether the view was non-empty, which
 * is the shape of a test that passes forever.
 */
function viewState(path: string): "current" | "stale" | "missing" {
  const db = new Database(path, { readonly: true });
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
  ).get() as { sql: string } | undefined;
  db.close();
  if (!row) return "missing";
  return row.sql.includes(ALLOCATIONS_MARKER) ? "current" : "stale";
}

if (!existsSync(LIVE)) {
  console.error(`${LIVE} does not exist — nothing to check.`);
  process.exit(1);
}

mkdirSync(".tmp", { recursive: true });
for (const f of [REFERENCE, `${REFERENCE}-wal`, `${REFERENCE}-shm`]) if (existsSync(f)) rmSync(f);

execSync("npx drizzle-kit push --force", {
  stdio: "ignore",
  env: { ...process.env, KHIPU_DB: REFERENCE, NODE_ENV: "development" },
});

const want = shapeOf(REFERENCE);
const have = shapeOf(resolve(LIVE));

console.log(`${LIVE} vs src/db/schema.ts\n`);

let differences = 0;

/* MISSING IS A FAILURE; EXTRA IS A REMARK, and that asymmetry is deliberate
   here in a way it is not in `migrations:check`. This reads the REAL database,
   which people have touched by hand: what the schema says and the database
   lacks is drift, and what the database has and the schema does not is usually
   a leftover worth seeing. Counting the latter would turn a hand-added index
   red under a `?` that reads as advisory — and that inconsistency is the one
   most likely to teach a reader to skim past the line that matters. */
/* The appliers' own bookkeeping is not schema. `__drizzle_migrations` is what
   drizzle-kit left behind; `schema_migrations` is what the migration chain
   keeps, and neither is declared in `src/db/schema.ts`. */
const BOOKKEEPING = new Set(["__drizzle_migrations", "schema_migrations"]);

const found = diffShapes(want, have).filter((d) => !BOOKKEEPING.has(d.table));

if (found.length) console.log(formatShapeDifferences(found));
for (const [, list] of groupByTable(found)) {
  differences += list.filter((d) => d.kind === "missing").length;
}

const view = viewState(resolve(LIVE));
if (view !== "current") {
  console.log(`  transaction_allocations`);
  console.log(view === "missing"
    ? "    ? view has not been built yet — the app builds it on first use"
    : "    ✗ view is STALE: its body no longer matches `db/allocations.ts`");
  if (view === "stale") differences++;
}

if (differences === 0) {
  console.log("  everything matches.");
} else {
  /* WHY THE SUITE WOULD NOT HAVE SEEN IT, which changed under this line. The
     unit tests used to build their database from `schema.ts`, so anything the
     declaration said was present for them by construction. They now build it
     from the migration chain — so the gap this script finds is between the
     REAL database and the declaration, and the suite still cannot see it,
     for a different reason: it never opens the real database at all. */
  console.log(
    `\n${differences} difference${differences === 1 ? "" : "s"}. ` +
    `The unit tests build their database from the migration chain and never open ` +
    `this one, so they would not have seen ${differences === 1 ? "it" : "these"}.`,
  );
}
process.exit(differences === 0 ? 0 : 1);
