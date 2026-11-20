import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  MigrationError,
  applyMigrations,
  currentVersion,
  migrationsIn,
  sqliteDriver,
} from "@/db/migrate";

/* ---------------------------------------------------------------------------
   Applying a versioned chain of migrations, and refusing to guess.

   THIS REPO HAS NEVER HAD A MIGRATION FILE. It had `drizzle-kit push`, which
   diffs the declaration against whatever the database currently is and applies
   the difference — and which deleted every transaction in the live database
   once, because adding one column made SQLite recreate the table and `--force`
   had suppressed the prompt that says so. A chain of files is the alternative:
   what runs is what was written down and reviewed, in an order that cannot
   change under anybody.

   `golang-migrate` is the applier in production. This one exists for the test
   store, and the reason is the unit loop: golang-migrate's SQLite driver
   requires CGO, so making it the only applier would put a Go toolchain or a
   container in the path of a suite that runs hundreds of times a day. So there
   are two appliers over ONE set of files, and the thing that keeps them
   honest is that they agree about `schema_migrations` — same table, same two
   columns, same single row.

   THE DIRTY FLAG IS THE INTERESTING PART, and getting it wrong makes it dead
   code. golang-migrate marks a version dirty BEFORE running it and clean
   after, so a migration that dies half-way leaves a record saying so. The
   tempting simplification — wrap the bookkeeping and the DDL in one
   transaction — means a failure rolls the dirty flag back too, and no database
   can ever be observed dirty. The refusal would then be a branch no test could
   reach and no operator would ever hit. So the DDL gets a transaction and the
   bookkeeping gets its own, which is what the tests below pin.
--------------------------------------------------------------------------- */

const DIR = ".tmp/migrate-tests";
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

let n = 0;
/** A throwaway migration directory holding exactly the files given. */
function chain(files: Record<string, string>): string {
  const dir = join(DIR, `chain-${n++}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

/** An in-memory database, so nothing here can touch a file at all. */
const memory = () => new Database(":memory:");

/* ── Reading the chain ────────────────────────────────────────────────────── */

test("MIGRATIONS RUN IN VERSION ORDER, and the version is a number rather than a string", () => {
  /* `000009` before `000010` is the case that sorts correctly either way.
     `9` before `10` is the one that does not, and a chain is only zero-padded
     by convention — golang-migrate itself parses the version as an integer. */
  const dir = chain({
    "10_ten.up.sql": "SELECT 1;",
    "10_ten.down.sql": "SELECT 1;",
    "9_nine.up.sql": "SELECT 1;",
    "9_nine.down.sql": "SELECT 1;",
  });

  assert.deepEqual(migrationsIn(dir).map((m) => m.version), [9, 10]);
});

test("every up migration must have a down migration, because a chain that cannot reverse is not one", () => {
  const dir = chain({ "000001_baseline.up.sql": "SELECT 1;" });

  assert.throws(() => migrationsIn(dir), (err: Error) => {
    assert.ok(err instanceof MigrationError);
    assert.match(err.message, /000001_baseline\.down\.sql/);
    return true;
  });
});

test("a file whose name is not a version and a title is refused, not skipped in silence", () => {
  /* Skipped is the dangerous reading: a migration nobody applied, in a
     directory that reports itself as fully applied. */
  const dir = chain({ "baseline.up.sql": "SELECT 1;" });

  assert.throws(() => migrationsIn(dir), /baseline\.up\.sql/);
});

test("two migrations claiming the same version are refused, since neither order is the right one", () => {
  const dir = chain({
    "000001_first.up.sql": "SELECT 1;",
    "000001_first.down.sql": "SELECT 1;",
    "000001_second.up.sql": "SELECT 1;",
    "000001_second.down.sql": "SELECT 1;",
  });

  assert.throws(() => migrationsIn(dir), /000001/);
});

test("A MIGRATION MAY NOT OPEN ITS OWN TRANSACTION, because the applier already wrapped it", () => {
  /* An acceptance criterion, and it is not pedantry: SQLite cannot nest a
     `BEGIN`, and a `COMMIT` half-way through a file would end the applier's
     transaction early — leaving the rest of the file running unprotected and
     the bookkeeping describing work that partly happened. */
  for (const statement of ["BEGIN;", "begin transaction;", "COMMIT;", "SAVEPOINT a;"]) {
    const dir = chain({
      "000001_baseline.up.sql": `CREATE TABLE t (id INTEGER);\n${statement}\n`,
      "000001_baseline.down.sql": "DROP TABLE t;",
    });

    assert.throws(() => migrationsIn(dir), /transaction/i,
      `${statement} was accepted inside a migration file`);
  }
});

test("a comment mentioning a transaction is not a transaction statement", () => {
  /* The first version of the check above matched the word anywhere in the file
     and rejected the baseline's own header comment, which explains why the
     files carry no transaction statements. */
  const dir = chain({
    "000001_baseline.up.sql":
      "-- No BEGIN or COMMIT here: the applier wraps each file in one transaction.\n"
      + "CREATE TABLE t (id INTEGER);\n",
    "000001_baseline.down.sql": "DROP TABLE t;",
  });

  assert.equal(migrationsIn(dir).length, 1);
});

/* ── Applying it ──────────────────────────────────────────────────────────── */

test("THE CHAIN BUILDS THE SCHEMA, and records where it got to", async () => {
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER PRIMARY KEY);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_more.up.sql": "CREATE TABLE b (id INTEGER PRIMARY KEY);",
    "000002_more.down.sql": "DROP TABLE b;",
  });

  const applied = await applyMigrations(sqliteDriver(db), migrationsIn(dir));

  assert.deepEqual(applied.map((m) => m.version), [1, 2]);
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as Array<{ name: string }>;
  assert.deepEqual(tables.map((t) => t.name), ["a", "b", "schema_migrations"]);
});

test("`schema_migrations` HAS THE SHAPE GOLANG-MIGRATE USES, since both appliers read it", async () => {
  /* One row, not a log: golang-migrate truncates and re-inserts. A second row
     here would make "what version is this database" a question with two
     answers, and production's applier would disagree with this one about which
     is current. */
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_more.up.sql": "CREATE TABLE b (id INTEGER);",
    "000002_more.down.sql": "DROP TABLE b;",
  });

  await applyMigrations(sqliteDriver(db), migrationsIn(dir));

  const rows = db.prepare("SELECT version, dirty FROM schema_migrations").all();
  assert.deepEqual(rows, [{ version: 2, dirty: 0 }]);

  /* THE LITERAL FROM golang-migrate v4.20.1, not a restatement of what this
     module happens to do — read out of
     `database/postgres/postgres.go`, which creates

       version bigint not null primary key, dirty boolean not null

     Its sqlite3 driver disagrees with its own postgres one (`version uint64,
     dirty bool` plus a separate UNIQUE INDEX, no NOT NULL and no primary key),
     so there is no single shape to match. The Postgres table is the one copied:
     it is where the two appliers actually have to agree, since golang-migrate
     will never apply to SQLite here, and it is the stricter of the two. */
  const columns = (db.prepare("PRAGMA table_info(schema_migrations)").all() as Array<{
    name: string; type: string; notnull: number; pk: number;
  }>).map((c) => `${c.name} ${c.type.toLowerCase()}${c.notnull ? " not null" : ""}${c.pk ? " primary key" : ""}`);
  assert.deepEqual(columns, ["version bigint not null primary key", "dirty boolean not null"]);
});

test("an already-applied chain is a no-op, so the suite can build a database twice", async () => {
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
  });
  const migrations = migrationsIn(dir);

  await applyMigrations(sqliteDriver(db), migrations);
  const again = await applyMigrations(sqliteDriver(db), migrations);

  assert.deepEqual(again, [], "a second run re-applied a migration");
  assert.deepEqual(await currentVersion(sqliteDriver(db)), { version: 1, dirty: false });
});

test("only the migrations above the current version run, not the whole chain again", async () => {
  const db = memory();
  const first = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
  });
  await applyMigrations(sqliteDriver(db), migrationsIn(first));

  /* The same version 1 file, plus a new 2. Re-running 1 would fail on
     `table a already exists`, which is how a chain that ignores its own
     bookkeeping announces itself. */
  const second = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_more.up.sql": "CREATE TABLE b (id INTEGER);",
    "000002_more.down.sql": "DROP TABLE b;",
  });

  const applied = await applyMigrations(sqliteDriver(db), migrationsIn(second));
  assert.deepEqual(applied.map((m) => m.version), [2]);
});

/* ── When one of them breaks ──────────────────────────────────────────────── */

test("A BROKEN MIGRATION THROWS, naming the file rather than only the SQL error", async () => {
  const db = memory();
  const dir = chain({
    "000001_broken.up.sql": "CREATE TABLE ( bad sql;",
    "000001_broken.down.sql": "SELECT 1;",
  });

  await assert.rejects(
    () => applyMigrations(sqliteDriver(db), migrationsIn(dir)),
    (err: Error) => {
      assert.ok(err instanceof MigrationError);
      assert.match(err.message, /000001_broken/);
      return true;
    },
  );
});

test("EACH MIGRATION IS ITS OWN TRANSACTION, so a failure does not half-apply the one before it", async () => {
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_broken.up.sql": "CREATE TABLE b (id INTEGER);\nCREATE TABLE ( bad sql;",
    "000002_broken.down.sql": "SELECT 1;",
  });

  await assert.rejects(() => applyMigrations(sqliteDriver(db), migrationsIn(dir)));

  const names = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all() as Array<{ name: string }>).map((t) => t.name);

  assert.ok(names.includes("a"), "the migration that succeeded was rolled back with the one that failed");
  assert.ok(!names.includes("b"),
    "the failed migration left half its work behind, so it was not wrapped in a transaction");
});

test("and it leaves the version DIRTY, which is the only reason the refusal below can exist", async () => {
  /* THE TEST THAT KEEPS THE DIRTY FLAG FROM BECOMING DEAD CODE. Wrapping the
     bookkeeping in the same transaction as the DDL would roll this back, no
     database could ever be observed dirty, and the next test would pass
     against a check nothing could ever trigger. */
  const db = memory();
  const dir = chain({
    "000001_broken.up.sql": "CREATE TABLE ( bad sql;",
    "000001_broken.down.sql": "SELECT 1;",
  });

  await assert.rejects(() => applyMigrations(sqliteDriver(db), migrationsIn(dir)));

  assert.deepEqual(await currentVersion(sqliteDriver(db)), { version: 1, dirty: true });
});

test("A DIRTY DATABASE IS REFUSED, rather than migrated further and hoped about", async () => {
  const db = memory();
  const broken = chain({
    "000001_broken.up.sql": "CREATE TABLE ( bad sql;",
    "000001_broken.down.sql": "SELECT 1;",
  });
  await assert.rejects(() => applyMigrations(sqliteDriver(db), migrationsIn(broken)));

  /* A fixed chain, applied to the database the broken one left behind. The
     state is unknown — version 1 may have applied nothing, or half of its
     statements — so continuing means building on a schema nobody can describe. */
  const fixed = chain({
    "000001_broken.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_broken.down.sql": "DROP TABLE a;",
  });

  await assert.rejects(
    () => applyMigrations(sqliteDriver(db), migrationsIn(fixed)),
    (err: Error) => {
      assert.ok(err instanceof MigrationError);
      assert.match(err.message, /dirty/i);
      assert.match(err.message, /1/, "the refusal does not say which version is dirty");
      return true;
    },
  );
});

/* ── Reversing it ─────────────────────────────────────────────────────────── */

test("the down migrations reverse the chain, which is what makes a bad deploy recoverable", async () => {
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_more.up.sql": "CREATE TABLE b (id INTEGER);",
    "000002_more.down.sql": "DROP TABLE b;",
  });
  const migrations = migrationsIn(dir);
  await applyMigrations(sqliteDriver(db), migrations);

  await applyMigrations(sqliteDriver(db), migrations, { to: 0 });

  const names = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all() as Array<{ name: string }>).map((t) => t.name);
  assert.deepEqual(names, ["schema_migrations"]);
  /* NO ROW, not a `version = 0` row. golang-migrate writes nothing for its nil
     version, and a zero would read to it as "version 0 has been applied" — a
     claim about a migration that does not exist, since the chain starts at 1.
     Verified against golang-migrate v4.20.1's own sqlite3 and postgres
     drivers, which both delete first and insert only when the version is real. */
  assert.equal(await currentVersion(sqliteDriver(db)), undefined);
});

test("A CHAIN LONGER THAN TWO COMES OFF ONE STEP AT A TIME, recording the version below each", async () => {
  /* Gapped versions on purpose: 1, 2, 5, 9. The version recorded after each
     step is the highest migration STILL applied, which is not the target and
     not `version - 1`. An earlier cut wrote `Math.max(below, target)` and
     recorded version 3 for a chain that has no migration 3 — invisible while
     every caller passed 0. */
  const db = memory();
  const files: Record<string, string> = {};
  for (const v of [1, 2, 5, 9]) {
    files[`00000${v}_t${v}.up.sql`] = `CREATE TABLE t${v} (id INTEGER);`;
    files[`00000${v}_t${v}.down.sql`] = `DROP TABLE t${v};`;
  }
  const migrations = migrationsIn(chain(files));
  const driver = sqliteDriver(db);
  await applyMigrations(driver, migrations);
  assert.deepEqual(await currentVersion(driver), { version: 9, dirty: false });

  await applyMigrations(driver, migrations, { to: 5 });
  assert.deepEqual(await currentVersion(driver), { version: 5, dirty: false },
    "reversing 9 should leave the database at 5, the highest still applied");

  await applyMigrations(driver, migrations, { to: 2 });
  assert.deepEqual(await currentVersion(driver), { version: 2, dirty: false });

  await applyMigrations(driver, migrations, { to: 0 });
  assert.equal(await currentVersion(driver), undefined);
});

test("A TARGET THAT IS NOT A MIGRATION VERSION RECORDS THE ONE BELOW IT, not the target", async () => {
  /* THE CASE THE TEST ABOVE MISSES, and it missed it by picking targets that
     happen to BE migration versions — where "the version below" and "the
     target" are the same number and a bug between them is invisible. A chain
     of 1, 2, 5 reversed to 3 is the case that separates them: migration 5
     comes off, 1 and 2 remain, and the database is at 2. Recording 3 would
     name a migration that has never existed, which the other applier reads as
     a version it has no file for. */
  const db = memory();
  const files: Record<string, string> = {};
  for (const v of [1, 2, 5]) {
    files[`00000${v}_t${v}.up.sql`] = `CREATE TABLE t${v} (id INTEGER);`;
    files[`00000${v}_t${v}.down.sql`] = `DROP TABLE t${v};`;
  }
  const migrations = migrationsIn(chain(files));
  const driver = sqliteDriver(db);
  await applyMigrations(driver, migrations);

  await applyMigrations(driver, migrations, { to: 3 });

  assert.deepEqual(await currentVersion(driver), { version: 2, dirty: false });
});

test("a reversal that fails part-way down stops there, dirty at the migration that failed", async () => {
  const db = memory();
  const migrations = migrationsIn(chain({
    "000001_a.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_a.down.sql": "DROP TABLE a;",
    "000002_b.up.sql": "CREATE TABLE b (id INTEGER);",
    "000002_b.down.sql": "DROP TABLE nonexistent_xyz;",
    "000003_c.up.sql": "CREATE TABLE c (id INTEGER);",
    "000003_c.down.sql": "DROP TABLE c;",
  }));
  const driver = sqliteDriver(db);
  await applyMigrations(driver, migrations);

  await assert.rejects(() => applyMigrations(driver, migrations, { to: 0 }));

  /* 3 came off; 2 failed. Dirty at 2, and `a` is untouched — the reversal did
     not carry on past the one it could not do. */
  assert.deepEqual(await currentVersion(driver), { version: 2, dirty: true });
  const names = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as Array<{ name: string }>).map((t) => t.name);
  assert.deepEqual(names, ["a", "b", "schema_migrations"]);
});

test("THE VERSION WRITE IS ONE TRANSACTION, or a crash between its halves reads as a fresh database", async () => {
  /* The write deletes the old row and inserts the new one. As two bare
     statements that is two implicit transactions, and dying between them
     leaves NO row — which the applier reads as "nothing has been migrated"
     and answers by re-running the whole chain against a populated database.
     Here the insert is made to fail, and what must survive is the old row. */
  const db = memory();
  const migrations = migrationsIn(chain({
    "000001_a.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_a.down.sql": "DROP TABLE a;",
  }));
  const driver = sqliteDriver(db);
  await applyMigrations(driver, migrations);

  // `version` is NOT NULL, so this insert cannot land.
  await assert.rejects(() => driver.write(null as unknown as number, false));

  assert.deepEqual(await currentVersion(driver), { version: 1, dirty: false },
    "the version row was lost, so the two halves of the write are not one transaction");
});

test("a down migration that fails names the DOWN file, which is the one to open", async () => {
  /* It named the `.up.sql` at first — the two share a version, and the up file
     is what the applier carries around. An operator reading that error greps
     for a file whose contents are not the SQL that just failed. */
  const db = memory();
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE nonexistent_xyz;",
  });
  const migrations = migrationsIn(dir);
  await applyMigrations(sqliteDriver(db), migrations);

  await assert.rejects(
    () => applyMigrations(sqliteDriver(db), migrations, { to: 0 }),
    (err: Error) => {
      assert.match(err.message, /000001_baseline\.down\.sql/);
      assert.doesNotMatch(err.message, /\.up\.sql/);
      return true;
    },
  );
});

test("and they come off in reverse order, because 2 was built on top of 1", async () => {
  const db = memory();
  const order: number[] = [];
  const dir = chain({
    "000001_baseline.up.sql": "CREATE TABLE a (id INTEGER);",
    "000001_baseline.down.sql": "DROP TABLE a;",
    "000002_more.up.sql": "CREATE TABLE b (id INTEGER REFERENCES a(id));",
    "000002_more.down.sql": "DROP TABLE b;",
  });
  const migrations = migrationsIn(dir);
  const driver = sqliteDriver(db);
  await applyMigrations(driver, migrations);

  const spy = {
    ...driver,
    exec: async (sql: string) => {
      if (sql.startsWith("DROP TABLE")) order.push(sql.includes(" a") ? 1 : 2);
      return driver.exec(sql);
    },
  };
  await applyMigrations(spy, migrations, { to: 0 });

  assert.deepEqual(order, [2, 1]);
});
