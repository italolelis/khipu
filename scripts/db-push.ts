#!/usr/bin/env tsx
/**
 * `drizzle-kit push`, rehearsed on a copy and verified on the way out.
 *
 * THIS SCRIPT EXISTS BECAUSE `drizzle-kit push --force` DELETED EVERY
 * TRANSACTION IN THE LIVE DATABASE. Adding one column made SQLite recreate the
 * table, the rows were not carried across, `--force` had suppressed the prompt
 * that warns about exactly that, and the command printed "Changes applied" and
 * exited 0. Nothing in the output suggested anything was wrong.
 *
 * So this does four things that a bare `push` does not:
 *
 *   1. REHEARSES the migration on a throwaway copy and compares row counts
 *      there. A destructive push fails on the copy, where it costs nothing.
 *   2. BACKS UP with `VACUUM INTO` rather than `cp`. The database runs in WAL
 *      mode, so `cp` copies only what has been checkpointed — the backups
 *      taken during the incident were each several hundred rows short, which
 *      was discovered while trying to restore from them.
 *   3. VERIFIES row counts per table afterwards and RESTORES automatically if
 *      any table shrank.
 *   4. Drops the application-managed views first, because drizzle-kit reads
 *      every object in `sqlite_master` and cannot process a view it does not
 *      know about — it either reports "Could not process view" and applies
 *      nothing, or hangs for ever.
 *
 * `--force` is refused against the real database. It is passed automatically
 * to the rehearsal, which is the only place running unattended is safe.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { syncAllocationsView } from "../src/db/allocations";

const LIVE = process.env.KHIPU_DB ?? "./data/khipu.db";
const args = process.argv.slice(2);

/** Counts per table, which is the only honest way to see a silent truncation. */
function census(path: string): Map<string, number> {
  const db = new Database(path, { readonly: true });
  const tables = (db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>).map((r) => r.name);
  const out = new Map<string, number>();
  for (const t of tables) {
    out.set(t, (db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get() as { n: number }).n);
  }
  db.close();
  return out;
}

/** Tables that lost rows. Empty means the migration preserved everything. */
function shrunk(before: Map<string, number>, after: Map<string, number>) {
  const lost: string[] = [];
  for (const [t, n] of before) {
    const now = after.get(t);
    // A table that no longer exists is the most severe case of shrinking.
    if (now === undefined) { if (n > 0) lost.push(`${t}: ${n} rows → table gone`); continue; }
    if (now < n) lost.push(`${t}: ${n} → ${now} (−${n - now})`);
  }
  return lost;
}

/** Transactional, WAL-aware, single file. Everything `cp` is not. */
function snapshot(from: string, to: string) {
  rmSync(to, { force: true });
  rmSync(`${to}-wal`, { force: true });
  rmSync(`${to}-shm`, { force: true });
  const db = new Database(from, { readonly: true });
  db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
  db.close();
}

type DroppedView = { name: string; sql: string };

/** Drop them, but REMEMBER THEM — `restoreViews` may have to put one back. */
function dropViews(path: string): DroppedView[] {
  const db = new Database(path);
  const views = (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view'")
    .all() as Array<{ name: string; sql: string | null }>)
    .filter((r): r is DroppedView => Boolean(r.sql));
  for (const v of views) db.exec(`DROP VIEW IF EXISTS "${v.name}"`);
  db.close();
  return views;
}

/**
 * Rebuild the views this application manages, and put back any it did not.
 *
 * THE SECOND HALF IS NOT BELT AND BRACES. `syncAllocationsView` deliberately
 * declines — returning "waiting" — on a database whose schema does not yet
 * support the current view body, because replacing a working view with one that
 * cannot be queried takes the app down. But `dropViews` above has already
 * removed the old one unconditionally, so declining would leave the database
 * with NO view at all, and every query that reads it fails with "no such
 * table". That is the same outage the guard exists to prevent, inverted.
 *
 * So anything still missing afterwards is restored verbatim from what was
 * dropped. `db:push` is not the place to change what a view means.
 */
function restoreViews(path: string, dropped: DroppedView[] = []) {
  const db = new Database(path);
  // Every guard — do the tables exist, are the columns there, is the view stale
  // — lives in the sync routine, so this and the connection in src/db cannot
  // drift apart.
  syncAllocationsView(db);
  const present = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'")
    .all() as Array<{ name: string }>).map((r) => r.name));
  for (const v of dropped) {
    if (present.has(v.name)) continue;
    db.exec(v.sql);
    console.log(`  restored view ${v.name} unchanged — the schema is not ready for the current one`);
  }
  db.close();
}

function push(path: string, extra: string[]) {
  execFileSync("npx", ["drizzle-kit", "push", ...args, ...extra], {
    stdio: "inherit",
    env: { ...process.env, KHIPU_DB: path },
  });
}

if (!existsSync(LIVE)) {
  // Nothing to lose and nothing to rehearse — a first-run database.
  console.log(`${LIVE} does not exist yet; pushing directly.`);
  push(LIVE, ["--force"]);
  restoreViews(LIVE);
  process.exit(0);
}

if (args.includes("--force")) {
  console.error(
    "Refusing --force against the real database.\n" +
    "That flag suppressed the prompt that would have stopped a table recreate,\n" +
    "and it cost every transaction in this database once already. The rehearsal\n" +
    "below runs with --force where it is safe; answer the prompt yourself here.",
  );
  process.exit(1);
}

const tmp = resolve(".tmp/db-push-rehearsal.db");
mkdirSync(dirname(tmp), { recursive: true });

const before = census(LIVE);
const rows = [...before.values()].reduce((a, b) => a + b, 0);
console.log(`${LIVE}: ${before.size} tables, ${rows.toLocaleString()} rows.`);

/* ---- 1. Rehearse ------------------------------------------------------- */
console.log("\nRehearsing the migration on a copy…");
snapshot(LIVE, tmp);
dropViews(tmp);
try {
  push(tmp, ["--force"]);
} catch {
  console.error("\nThe migration failed on the copy. The real database was not touched.");
  process.exit(1);
}

const lost = shrunk(before, census(tmp));
if (lost.length) {
  console.error("\nTHE MIGRATION LOSES DATA. Nothing has been written to the real database.");
  for (const l of lost) console.error(`  ${l}`);
  console.error(
    "\nSQLite cannot always alter a table in place; drizzle-kit recreates it, and\n" +
    "a recreate that does not carry the rows across looks exactly like a success.\n" +
    "Write the migration by hand (ALTER TABLE ADD COLUMN is safe) instead.",
  );
  process.exit(1);
}
console.log("Rehearsal preserved every row.");

/* ---- 2. Back up, then do it for real ----------------------------------- */
const backup = resolve(`.tmp/khipu-before-push-${before.get("transactions") ?? 0}rows.db`);
snapshot(LIVE, backup);
console.log(`\nBacked up to ${backup} (VACUUM INTO, so the WAL is included).`);

const hadViews = dropViews(LIVE);
if (hadViews.length) console.log(`Dropped ${hadViews.length} view(s) so drizzle-kit can read the schema.`);

let failed = false;
try {
  push(LIVE, []);
} catch {
  failed = true;
}

restoreViews(LIVE, hadViews);

/* ---- 3. Verify, and undo if it went wrong anyway ------------------------ */
const after = census(LIVE);
const realLost = shrunk(before, after);
if (realLost.length) {
  console.error("\nROWS WERE LOST DESPITE THE REHEARSAL. Restoring from the backup.");
  for (const l of realLost) console.error(`  ${l}`);
  snapshot(backup, LIVE);
  restoreViews(LIVE, hadViews);
  console.error(`Restored. The damaged database is not kept; the backup is at ${backup}.`);
  process.exit(1);
}

rmSync(tmp, { force: true });
console.log(failed ? "\ndrizzle-kit push failed; no rows were lost." : "\nDone. Row counts unchanged.");
process.exit(failed ? 1 : 0);
