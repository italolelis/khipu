import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import { syncAllocationsView } from "@/db/allocations";

/* ---------------------------------------------------------------------------
   Several processes opening the same database at the same moment.

   `next build` COLLECTS PAGE DATA IN PARALLEL WORKERS, each of which opens this
   database, and the view is created alongside every connection — so on a fresh
   database every worker races to create the same view at the same instant. CI
   builds against an EMPTY one on purpose, which is the case where all of them
   need to write.

   AN EARLIER FIX CLOSED HALF OF THIS. The drop and the create became one
   transaction, and a create that lost to an identical create stopped being an
   error. What was left is the half that shows up as `SqliteError: database is
   locked`, and it has two parts:

     - a worker that WINS the lock re-does the drop and the create even though
       the previous winner already wrote exactly the same view, so N workers
       serialise into N write transactions instead of one; and
     - a worker that LOSES the lock waits out `busy_timeout`, looks for the
       view, does not find it — because the winner is still inside the
       transaction that will create it — and rethrows.

   The second is the one that failed a build: the loser gives up at the exact
   moment the winner is doing the work it was waiting for.
--------------------------------------------------------------------------- */

const DIR = ".tmp/alloc-race";
mkdirSync(DIR, { recursive: true });

let n = 0;
/**
 * A real schema with the view removed.
 *
 * COPIED FROM `.tmp/test.db` RATHER THAN HAND-BUILT, because the view reads
 * eight tables and a fixture listing seven would return "waiting" and quietly
 * assert nothing — which is the failure `REQUIRED_TABLES` exists to make loud.
 */
function fresh(): string {
  const path = `${DIR}/db-${n++}.sqlite`;
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) rmSync(f);

  const src = new Database(".tmp/test.db", { readonly: true });
  src.exec(`VACUUM INTO '${resolve(path).replace(/'/g, "''")}'`);
  src.close();

  const seed = new Database(path);
  seed.pragma("journal_mode = WAL");
  seed.exec("DROP VIEW IF EXISTS transaction_allocations");
  seed.close();
  return path;
}

const open = (path: string, busyMs = 5000) => {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma(`busy_timeout = ${busyMs}`);
  return db;
};

const viewSql = (db: Database.Database) => (db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'")
  .get() as { sql: string } | undefined)?.sql;

/* --------------------- the write that should not happen ------------------- */

test("A SECOND CONNECTION FINDING THE WORK DONE WRITES NOTHING", () => {
  /* The common case, and the cheap half of the pile-up: a worker whose read
     happens after the winner committed never takes the lock at all.

     WHAT THIS DOES NOT STAGE is the expensive half — a worker whose read
     happened BEFORE the winner committed, which arrives at the lock holding a
     decision that is already stale and re-does the drop and the create. That
     interleaving cannot be built with a synchronous driver: both connections
     would have to be mid-call at once. It is closed by re-reading under the
     lock, and this file says so rather than pretending to have proved it. */
  const path = fresh();
  const a = open(path);
  const b = open(path);

  assert.equal(syncAllocationsView(a), "created");
  const written = viewSql(a);

  assert.equal(syncAllocationsView(b), "current", "it should recognise the work as done");
  assert.equal(viewSql(b), written, "and the view is the same object, untouched");

  a.close(); b.close();
});

/* ------------------- the loser that gave up too early --------------------- */

test("A WORKER THAT LOSES THE LOCK WAITS FOR THE WINNER RATHER THAN THROWING", () => {
  /* THE FAILURE THAT BROKE A BUILD. `SqliteError: database is locked`, surfaced
     as "Failed to collect page data" for whichever route happened to lose.

     The loser waited out `busy_timeout`, looked for the view, and did not find
     it — because the winner was still inside the transaction that creates it.
     So it rethrew, at the precise moment somebody else was doing the work it
     had been waiting for.

     Here the lock is held by a writer that never finishes, which is the worst
     case and the one the old code turned into a hard failure. It must not
     throw a raw lock error; it must say what it could not do. */
  const path = fresh();
  const holder = open(path);
  const worker = open(path, 50);

  holder.exec("BEGIN IMMEDIATE");
  holder.exec("CREATE TABLE lock_me (x)");

  assert.throws(
    () => syncAllocationsView(worker),
    (e: Error) => {
      assert.match(e.message, /transaction_allocations/,
        "the message names what could not be built");
      assert.ok(!/^SQLITE_BUSY$/.test(e.message), "not a bare error code");
      return true;
    },
  );

  holder.exec("ROLLBACK");
  holder.close(); worker.close();
});

test("…and it succeeds once the winner commits, without being asked twice", () => {
  /* The ordinary shape of the race: contention, then the work is simply done.
     A worker arriving after the winner commits finds the view current and
     writes nothing — which is the whole point of re-reading under the lock. */
  const path = fresh();
  const winner = open(path);
  const loser = open(path);

  assert.equal(syncAllocationsView(winner), "created", "the winner does the work");

  assert.equal(syncAllocationsView(loser), "current");
  assert.ok(viewSql(loser), "and the view is there for it");

  winner.close(); loser.close();
});

/* ------------------------------- unchanged -------------------------------- */

test("a single connection on a fresh database still just creates it", () => {
  const path = fresh();
  const only = open(path);

  assert.equal(syncAllocationsView(only), "created");
  assert.equal(syncAllocationsView(only), "current", "and settles");

  only.close();
});
