import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMigrations,
  currentVersion,
  pgDriver,
  sqliteDriver,
  type Migration,
  type PgConnection,
} from "@/db/migrate";
import Database from "better-sqlite3";

/* ---------------------------------------------------------------------------
   The SQL the Postgres migration driver issues, asserted with no server.

   WHY THE STATEMENTS AND NOT THE OUTCOME, when everything else in this repo is
   told to assert a figure rather than a query. Because for THIS driver the
   statements are the contract. `golang-migrate` is the applier in production
   and this driver is the second reader of its table, so "the two appliers
   agree about `schema_migrations`" is a claim about DDL text — and the only
   way to check it against a Postgres would be to run golang-migrate, which
   needs a Go toolchain. The behavioural half is covered against a real server
   in `src/db/__live__/postgres.test.ts`; this half is the half CI can see.

   A FAKE CONNECTION RATHER THAN A POOL, which is exactly the property the
   driver's parameter type exists to allow: it takes one thing that answers
   queries, so a recorder satisfies it. Nothing here opens a socket and nothing
   here needs Docker.
--------------------------------------------------------------------------- */

/** A connection that records what it was asked and answers with fixed rows. */
function recorder(answers: Record<string, unknown[]> = {}) {
  const sql: string[] = [];
  const values: (unknown[] | undefined)[] = [];
  const connection: PgConnection = {
    async query(text, params) {
      sql.push(text);
      values.push(params);
      const key = Object.keys(answers).find((k) => text.includes(k));
      return { rows: key ? answers[key]! : [] };
    },
  };
  return { connection, sql, values };
}

/** A connection that fails the nth statement matching a pattern. */
function failingOn(pattern: RegExp) {
  const sql: string[] = [];
  const connection: PgConnection = {
    async query(text) {
      sql.push(text);
      if (pattern.test(text)) throw new Error(`syntax error at or near "oops"`);
      return { rows: [] };
    },
  };
  return { connection, sql };
}

const migration = (version: number, up: string, down: string): Migration => ({
  version,
  title: "test",
  name: `${String(version).padStart(6, "0")}_test.up.sql`,
  downName: `${String(version).padStart(6, "0")}_test.down.sql`,
  up,
  down,
});

/* ── The one place the two appliers have to agree ─────────────────────────── */

test("`ensureTable` EMITS GOLANG-MIGRATE'S POSTGRES DDL VERBATIM, because it is the other applier's table", async () => {
  /* Read out of golang-migrate v4 `database/postgres`:

       CREATE TABLE IF NOT EXISTS "schema_migrations"
         (version bigint not null primary key, dirty boolean not null)

     This is NOT a style choice and must not be tidied into this file's own
     casing. On Postgres golang-migrate is the applier that runs in production
     and this driver is the second reader of the table it creates; if the two
     declare different columns then whichever runs first wins and the other
     fails on a database it believes it understands. The SQLite table above is
     free to be written in this repo's casing precisely because nothing else
     ever creates it. */
  const { connection, sql } = recorder();
  await pgDriver(connection).ensureTable();

  assert.deepEqual(sql, [
    'CREATE TABLE IF NOT EXISTS "schema_migrations" '
    + "(version bigint not null primary key, dirty boolean not null)",
  ]);
});

test("and the two drivers declare the same two columns, or either applier reads the other's table wrong", async () => {
  /* Deliberately a comparison of the DECLARATIONS rather than of a hardcoded
     string in each: a column added to one table and forgotten in the other is
     the failure, and that is a difference between the two files. */
  const { connection, sql } = recorder();
  await pgDriver(connection).ensureTable();
  const postgres = sql[0]!.toLowerCase();

  const sqlite = new Database(":memory:");
  await sqliteDriver(sqlite).ensureTable();
  const declared = sqlite.prepare(
    "SELECT sql FROM sqlite_master WHERE name = 'schema_migrations'",
  ).get() as { sql: string };
  sqlite.close();
  const sqliteDdl = declared.sql.toLowerCase();

  for (const ddl of [postgres, sqliteDdl]) {
    assert.match(ddl, /version\s+bigint\s+not\s+null\s+primary\s+key/);
    assert.match(ddl, /dirty\s+boolean\s+not\s+null/);
  }
});

/* ── Reading the version ──────────────────────────────────────────────────── */

test("A VERSION ARRIVING AS A STRING IS MADE A NUMBER, or a migrated database reads as needing work", async () => {
  /* `pg` returns `bigint` as a string, because it will not silently narrow 64
     bits into a double. The applier then asks `to === from` — strictly — so
     `1 === "1"` is false, a fully-migrated database looks like one with work
     outstanding, and it falls through to the branch that REVERSES the chain. */
  const { connection } = recorder({ "FROM \"schema_migrations\"": [{ version: "1", dirty: false }] });

  const at = await pgDriver(connection).read();

  assert.deepEqual(at, { version: 1, dirty: false });
  assert.equal(typeof at!.version, "number");
});

test("an empty `schema_migrations` reads as undefined rather than as version 0", async () => {
  /* golang-migrate writes NO ROW for its nil version, so "nothing applied" and
     "version 0 is applied" have to stay distinguishable — this chain starts at
     1 and has no version 0 for a row to be describing. */
  const { connection } = recorder();
  assert.equal(await pgDriver(connection).read(), undefined);
});

/* ── Writing the version ──────────────────────────────────────────────────── */

test("THE BOOKKEEPING WRITE IS ONE TRANSACTION, so a crash cannot leave the table empty", async () => {
  /* Two bare statements are two implicit transactions on Postgres exactly as
     on SQLite, and a crash between the truncate and the insert leaves NO ROW —
     which reads as a database nothing has migrated. The applier would then
     re-run the whole chain against a populated database, fail on "relation
     already exists", and mark it dirty at version 1. */
  const { connection, sql, values } = recorder();

  await pgDriver(connection).write(1, false);

  assert.deepEqual(sql, [
    "BEGIN",
    'TRUNCATE "schema_migrations"',
    'INSERT INTO "schema_migrations" (version, dirty) VALUES ($1, $2)',
    "COMMIT",
  ]);
  assert.deepEqual(values[2], [1, false]);
});

test("a failed bookkeeping write rolls back rather than leaving the transaction open", async () => {
  /* An open transaction on a pooled connection is worse than the failed write:
     the client goes back to the pool holding locks, and the next checkout
     inherits them. */
  const { connection, sql } = failingOn(/^INSERT/);

  await assert.rejects(() => pgDriver(connection).write(1, false));
  assert.equal(sql.at(-1), "ROLLBACK");
});

test("`clear` removes the row instead of writing version 0", async () => {
  const { connection, sql } = recorder();
  await pgDriver(connection).clear();
  assert.deepEqual(sql, ['TRUNCATE "schema_migrations"']);
});

/* ── Running a migration ──────────────────────────────────────────────────── */

test("A MIGRATION IS SENT WITH NO PARAMETERS, or a file of many statements fails on the second semicolon", async () => {
  /* `pg` picks the protocol from whether values were passed: no values means
     the simple query protocol, which accepts a script; an empty array means
     the extended protocol, which accepts exactly one statement. The baseline
     is 42 tables and 67 foreign keys in one file. */
  const { connection, sql, values } = recorder();

  await pgDriver(connection).exec("CREATE TABLE a (id integer);\nCREATE TABLE b (id integer);");

  assert.equal(sql.length, 1);
  assert.equal(values[0], undefined);
});

test("a migration that fails is rolled back AND the connection is left usable, or the dirty flag never lands", async () => {
  /* A statement that errors aborts the Postgres transaction, and every later
     query on that connection answers "current transaction is aborted" until it
     is rolled back. Without the ROLLBACK the applier's own attempt to record
     the failure as dirty would itself fail — turning a legible "dirty at
     version 1" into an error about transaction state. */
  const { connection, sql } = failingOn(/CREATE TABLE/);

  await assert.rejects(() => pgDriver(connection).transaction(
    () => pgDriver(connection).exec("CREATE TABLE a (id integer);"),
  ));

  assert.deepEqual(sql, ["BEGIN", "CREATE TABLE a (id integer);", "ROLLBACK"]);
});

/* ── The applier over the Postgres driver ─────────────────────────────────── */

test("THE APPLIER MARKS DIRTY BEFORE THE DDL AND CLEAN AFTER, on this driver too", async () => {
  /* The dirty flag is the feature that tells an operator WHICH migration died,
     and it only works because the bookkeeping is outside the DDL's
     transaction. One transaction around both would roll the flag back with
     everything else and no database could ever be observed dirty. */
  const { connection, sql, values } = recorder();

  await applyMigrations(pgDriver(connection), [migration(1, "CREATE TABLE a (id integer);", "DROP TABLE a;")]);

  const inserts = sql
    .map((text, i) => ({ text, params: values[i] }))
    .filter((s) => s.text.startsWith("INSERT"))
    .map((s) => s.params);
  assert.deepEqual(inserts, [[1, true], [1, false]]);

  // And the DDL ran between the two, inside its own transaction.
  const ddl = sql.indexOf("CREATE TABLE a (id integer);");
  assert.ok(ddl > 0, "the migration body was never executed");
  assert.equal(sql[ddl - 1], "BEGIN");
  assert.equal(sql[ddl + 1], "COMMIT");
});

test("reversing the last migration clears the row rather than recording version 0", async () => {
  const { connection, sql } = recorder({
    "FROM \"schema_migrations\"": [{ version: "1", dirty: false }],
  });

  const done = await applyMigrations(
    pgDriver(connection),
    [migration(1, "CREATE TABLE a (id integer);", "DROP TABLE a;")],
    { to: 0 },
  );

  assert.deepEqual(done.map((m) => m.version), [1]);
  assert.ok(sql.includes("DROP TABLE a;"), "the down migration was never executed");
  // `clear`, and no `INSERT` of a version zero after it.
  assert.equal(sql.at(-1), 'TRUNCATE "schema_migrations"');
});

test("`currentVersion` creates the table first, so an untouched Postgres answers rather than failing", async () => {
  /* The version report in the app calls this against whatever is there. A
     fresh volume has no `schema_migrations` at all, and "relation does not
     exist" is not the answer to "which migrations have been applied". */
  const { connection, sql } = recorder();

  assert.equal(await currentVersion(pgDriver(connection)), undefined);
  assert.match(sql[0]!, /^CREATE TABLE IF NOT EXISTS/);
});
