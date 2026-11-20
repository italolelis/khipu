/**
 * A versioned chain of migrations, and the applier the test store uses.
 *
 * WHAT THIS REPLACES IS `drizzle-kit push`, which asks the live database what
 * it currently looks like, diffs the declaration against that, and applies the
 * difference. It deleted every transaction in the real database once: adding
 * one column made SQLite recreate the table, the rows were not carried across,
 * and `--force` had suppressed the prompt that says so. The output was
 * "Changes applied" and an exit code of 0. A chain of files is the alternative
 * — what runs is what somebody wrote down and reviewed, in an order that
 * cannot change under them.
 *
 * THERE ARE TWO APPLIERS OVER ONE SET OF FILES, and that is deliberate rather
 * than duplicated effort. `golang-migrate` is the only applier in production;
 * this one exists for the test store, because golang-migrate's SQLite driver
 * requires CGO and making it the only applier would put a Go toolchain or a
 * container in the path of a suite that runs hundreds of times a day. What
 * keeps the two honest is `schema_migrations`: same table, same two columns,
 * same single row, so either applier can read what the other left.
 *
 * `schema_migrations` HERE IS THE POSTGRES DRIVER'S TABLE, and that choice is
 * forced by golang-migrate disagreeing with itself. Read out of v4.20.1:
 *
 *   postgres   version bigint not null primary key, dirty boolean not null
 *   sqlite3    version uint64, dirty bool  + a separate UNIQUE INDEX on version
 *
 * So there is no single "shape golang-migrate uses". The Postgres one is
 * copied, because Postgres is the only store golang-migrate will ever actually
 * apply to here and therefore the only place the two appliers have to agree —
 * and because it is the stricter of the two: `NOT NULL` and a real primary key
 * reject only rows the looser table would already treat as nonsense. The write
 * path matches both drivers, which do agree: delete-or-truncate, then insert.
 *
 * TWO DELIBERATE DIVERGENCES, so nobody reads this as a faithful port. Below
 * the bottom of the chain this writes no row, as golang-migrate does for its
 * nil version. But a failure is recorded dirty AT THE MIGRATION THAT FAILED,
 * where golang-migrate records it against the target version — because the
 * error has to name a file somebody can open, and the target names nothing.
 *
 * THE DIRTY FLAG IS WHY THE BOOKKEEPING IS NOT IN THE MIGRATION'S TRANSACTION.
 * golang-migrate marks a version dirty before running it and clean afterwards,
 * so a migration that dies half-way leaves a record saying which one and that
 * its outcome is unknown. The tempting simplification is one transaction around
 * both the DDL and the bookkeeping — and it quietly destroys the feature: a
 * failure rolls the dirty flag back with everything else, no database can ever
 * be observed dirty, and the refusal becomes a branch nothing can reach. So the
 * DDL gets a transaction of its own and the two bookkeeping writes get theirs.
 *
 * The surface is async because the Postgres driver is, and a caller should not
 * have to know which store it is talking to. Nothing here opens a connection:
 * the driver is handed in.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type DatabaseType from "better-sqlite3";

/** A migration chain that cannot be applied, or a file that should not exist. */
export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MigrationError";
  }
}

export type Migration = {
  version: number;
  title: string;
  /** Both file names, so an error names the file a reader should open. */
  name: string;
  downName: string;
  up: string;
  down: string;
};

/** Where `schema_migrations` says the database is. */
export type Version = { version: number; dirty: boolean };

/**
 * The bit of a database this applier needs, and nothing else.
 *
 * A plain object rather than a class, so a test can wrap one method with a
 * spread and leave the rest alone. Split this way so that `sqliteDriver` and
 * `pgDriver` below supply the same six operations and the ordering logic above
 * stays the one implementation both stores run.
 */
export interface MigrationDriver {
  /** A whole migration file, executed as one script. */
  exec(sql: string): Promise<void>;
  /** `CREATE TABLE IF NOT EXISTS schema_migrations`, in this dialect. */
  ensureTable(): Promise<void>;
  read(): Promise<Version | undefined>;
  write(version: number, dirty: boolean): Promise<void>;
  /** Back to "nothing applied": no row at all, which is golang-migrate's nil version. */
  clear(): Promise<void>;
  transaction<T>(run: () => Promise<T>): Promise<T>;
}

/* ---------------------------------------------------------------------------
   `{version}_{title}.up.sql`, which is golang-migrate's convention and
   therefore not ours to choose. The version is parsed as an integer because
   that is how golang-migrate orders the chain: the zero padding is a courtesy
   to `ls`, and a chain that sorted lexically would put 10 before 9 the first
   time somebody dropped the padding.
--------------------------------------------------------------------------- */
const FILENAME = /^(\d+)_(.+)\.(up|down)\.sql$/;

/**
 * SQL with its comments removed, for the transaction check below.
 *
 * The first version of that check matched the word `BEGIN` anywhere in the
 * file and rejected the baseline's own header — a comment whose entire purpose
 * is to explain that the file carries no transaction statements.
 */
const withoutComments = (sql: string) =>
  sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");

const TRANSACTION = /\b(begin|commit|rollback|savepoint|release)\b/i;

/**
 * The chain in a directory, in the order it must run.
 *
 * Every complaint here is a refusal rather than a skip. A migration this
 * function declined to return is a migration nobody applied, in a directory
 * that afterwards reports itself as fully applied — which is the one failure
 * mode of a chain that no later check can see.
 */
export function migrationsIn(dir: string): Migration[] {
  /* ---------------------------------------------------------------------------
     THE `turbopackIgnore` COMMENTS IN THIS FUNCTION ARE LOAD-BEARING, for the
     same reason the ones in `src/lib/crypto.ts` are, and that comment block is
     the long version.

     Turbopack reads `fs` calls statically to decide which files a route needs
     shipped with it. These paths are arguments, which is not something it can
     evaluate, so it gives up and traces THE WHOLE PROJECT into that route's
     bundle — reported obliquely as "Encountered unexpected file in NFT list"
     naming a file nothing imports. `build-env.test.ts` fails on any such call
     that does not say so.

     Ignoring is correct here and not a silencing, and the case is stronger than
     the keyfile's: a keyfile is at least read at runtime by the app, whereas
     nothing in a route ever reads a migration. These files are read by the
     one-shot migration job and by `scripts/test-db.ts`. What the APP needs at
     startup is the version in `schema_migrations`, which is a query and not a
     file.
  --------------------------------------------------------------------------- */
  const files = readdirSync(/* turbopackIgnore: true */ dir)
    .filter((f) => f.endsWith(".sql")).sort();

  const ups = new Map<number, { title: string; name: string }>();
  const downs = new Map<number, string>();

  for (const file of files) {
    const match = FILENAME.exec(file);
    if (!match) {
      throw new MigrationError(
        `${join(dir, file)} is not named {version}_{title}.up.sql or .down.sql, so its `
        + "place in the chain is undecidable. Rename it or move it out of the directory.",
      );
    }
    const [, digits, title, direction] = match;
    const version = Number(digits);
    if (direction === "down") {
      downs.set(version, file);
      continue;
    }
    const existing = ups.get(version);
    if (existing) {
      throw new MigrationError(
        `two migrations claim version ${version}: ${existing.name} and ${file}. `
        + "Neither order is the right one, and the applier would pick by filename.",
      );
    }
    ups.set(version, { title: title!, name: file });
  }

  const out: Migration[] = [];
  for (const [version, { title, name }] of ups) {
    const downName = downs.get(version);
    if (!downName) {
      throw new MigrationError(
        `${name} has no down migration. Expected ${join(dir, `${name.replace(/\.up\.sql$/, "")}.down.sql`)} `
        + "— a chain that cannot reverse is not a chain, it is a one-way schema edit.",
      );
    }

    const up = readFileSync(/* turbopackIgnore: true */ join(dir, name), "utf8");
    const down = readFileSync(/* turbopackIgnore: true */ join(dir, downName), "utf8");
    for (const [file, sql] of [[name, up], [downName, down]] as const) {
      if (TRANSACTION.test(withoutComments(sql))) {
        throw new MigrationError(
          `${file} contains an explicit transaction statement. The applier wraps each `
          + "migration in one transaction: SQLite cannot nest a BEGIN, and a COMMIT "
          + "part-way through would end that transaction early and leave the rest of "
          + "the file running unprotected.",
        );
      }
    }

    out.push({ version, title, name, downName, up, down });
  }

  return out.sort((a, b) => a.version - b.version);
}

/* ---------------------------------------------------------------------------
   The SQLite driver.

   `bigint` and `boolean` are golang-migrate's own column types. SQLite will
   store whatever it is given regardless, and writing them down the way the
   other applier does is what makes the two tables the same table rather than
   two tables that happen to work.
--------------------------------------------------------------------------- */
const SCHEMA_MIGRATIONS = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version BIGINT NOT NULL PRIMARY KEY,
  dirty BOOLEAN NOT NULL
)`;

/**
 * The version at the top of a chain, or 0 for a chain with no files.
 *
 * ONE IMPLEMENTATION BECAUSE THERE ARE TWO CALLERS AND THEY MUST AGREE.
 * `next.config.ts` stamps this into the build as the version the image expects,
 * and `health.test.ts` reads it to check the two dialects' chains still end
 * together. Written twice, the build could stamp one answer while the test
 * asserted another — and the whole point of the stamp is that it is the number
 * `/ready` compares a real database against.
 *
 * ZERO RATHER THAN `undefined` FOR AN EMPTY CHAIN, matching `applyMigrations`,
 * which uses the same 0 as "below the bottom". A database with no row applied
 * is a different thing and is `undefined` there — see `down()`.
 */
export function topVersion(dir: string): number {
  const chain = migrationsIn(dir);
  return chain.length ? chain[chain.length - 1]!.version : 0;
}

export function sqliteDriver(db: DatabaseType.Database): MigrationDriver {
  return {
    async exec(sql) {
      db.exec(sql);
    },
    async ensureTable() {
      db.exec(SCHEMA_MIGRATIONS);
    },
    async read() {
      const row = db.prepare("SELECT version, dirty FROM schema_migrations LIMIT 1")
        .get() as { version: number; dirty: number } | undefined;
      return row ? { version: Number(row.version), dirty: Boolean(row.dirty) } : undefined;
    },
    async write(version, dirty) {
      /* Delete then insert, because golang-migrate holds exactly one row — a
         log of applied versions would make "which version is this database" a
         question with two answers, and the two appliers would not always pick
         the same one.
 
         AND THE PAIR IS ONE TRANSACTION, which the first version of this was
         not. Two bare statements are two implicit transactions, so a crash
         between them leaves the table EMPTY — and an empty table reads as a
         database nothing has migrated. The applier would then re-run the whole
         chain against a populated database, fail on `table already exists`,
         and mark it dirty at version 1: a state indistinguishable from a fresh
         database that needs hand surgery to leave.
 
         This is NOT the separation the dirty flag depends on. That one is
         bookkeeping versus DDL; these two writes are a single bookkeeping
         update and have no reason to be divisible. */
      db.exec("BEGIN");
      try {
        db.exec("DELETE FROM schema_migrations");
        db.prepare("INSERT INTO schema_migrations (version, dirty) VALUES (?, ?)")
          .run(version, dirty ? 1 : 0);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async clear() {
      db.exec("DELETE FROM schema_migrations");
    },
    async transaction(run) {
      /* Written out rather than using better-sqlite3's own `db.transaction()`,
         which refuses a function that returns a promise — and this surface is
         async so that the Postgres driver can share the applier above. */
      db.exec("BEGIN");
      try {
        const result = await run();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

/* ---------------------------------------------------------------------------
   The Postgres driver.

   THIS IS THE ONE PLACE THE TWO APPLIERS GENUINELY HAVE TO AGREE. On SQLite
   the driver above is the only applier that will ever run; on Postgres
   `golang-migrate` is the real one and this driver is the second reader of its
   table. So the DDL below is golang-migrate's postgres DDL verbatim, down to
   the lower case and the unquoted column types — `version bigint not null
   primary key, dirty boolean not null`, out of v4's `database/postgres`. It is
   not a transliteration of the SQLite table above, and it must not be tidied
   into one: the SQLite table is the same shape written in this file's own
   casing, because nothing but this file ever creates it.

   IT TAKES ONE CONNECTION AND REFUSES A POOL, and that is the whole reason the
   parameter is typed structurally rather than as `Pool`. `transaction()` issues
   `BEGIN`, then the migration's DDL, then `COMMIT` as three separate calls, and
   a pool is free to hand each of them a different backend — which would open a
   transaction on one connection, run 42 `CREATE TABLE`s outside any
   transaction on another, and commit nothing on a third. A failed migration
   would then leave half a schema behind with the bookkeeping saying it rolled
   back. `pg` cannot detect this; it just works differently under load. So the
   caller checks a client out of the pool and hands it here.

   AND NOTHING HERE OPENS A CONNECTION, same as the SQLite driver: the type
   below is satisfied by a `PoolClient`, a `Client`, or a fake that records the
   SQL it was given — which is what lets the statements this emits be asserted
   with no server anywhere.

   THE WRITE PATH IS `TRUNCATE` THEN `INSERT`, IN ONE TRANSACTION, which is
   what golang-migrate's postgres driver does and not a choice made here. Two
   bare statements are two implicit transactions, and a crash between them
   leaves the table empty — a database that has been fully migrated reading as
   one nothing has touched.
--------------------------------------------------------------------------- */

/**
 * The bit of `pg` this driver needs: one connection that answers queries.
 *
 * Structural rather than `import type { PoolClient } from "pg"` so that this
 * module keeps its current property of naming no driver at runtime — and so a
 * test can pass an object that only records SQL.
 */
export interface PgConnection {
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** golang-migrate v4 `database/postgres`, verbatim. Do not reformat. */
const SCHEMA_MIGRATIONS_PG =
  `CREATE TABLE IF NOT EXISTS "schema_migrations" `
  + `(version bigint not null primary key, dirty boolean not null)`;

export function pgDriver(client: PgConnection): MigrationDriver {
  return {
    async exec(sql) {
      /* No parameters, deliberately: `pg` sends a query with no values over
         the simple query protocol, which is the only one that accepts a
         script of many statements. Passing an empty array instead would use
         the extended protocol and fail on the second semicolon. */
      await client.query(sql);
    },
    async ensureTable() {
      await client.query(SCHEMA_MIGRATIONS_PG);
    },
    async read() {
      const { rows } = await client.query(
        'SELECT version, dirty FROM "schema_migrations" LIMIT 1',
      );
      const row = rows[0] as { version: string | number; dirty: boolean } | undefined;
      /* `bigint` ARRIVES AS A STRING, and the conversion is not cosmetic. `pg`
         will not narrow a 64-bit integer to a double on the reader's behalf, so
         this column comes back as `"1"`. The applier above then asks
         `to === from` to decide whether there is anything to do — a STRICT
         comparison, so `1 === "1"` is false and a database that is fully
         migrated reads as one that needs work, falls through to the down
         branch, and starts reversing the chain.

         `dirty` NEEDS NO SUCH CONVERSION AND THE ASYMMETRY IS DELIBERATE.
         `sqliteDriver` above wraps it in `Boolean()` because SQLite has no
         boolean type and better-sqlite3 hands back the 0 or 1 that is actually
         stored; `pg` decodes a real `boolean` column into a real boolean, so a
         wrapper here would only hide that the two drivers read the same column
         out of two type systems. */
      return row ? { version: Number(row.version), dirty: row.dirty } : undefined;
    },
    async write(version, dirty) {
      await client.query("BEGIN");
      try {
        await client.query('TRUNCATE "schema_migrations"');
        await client.query(
          'INSERT INTO "schema_migrations" (version, dirty) VALUES ($1, $2)',
          [version, dirty],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    },
    async clear() {
      await client.query('TRUNCATE "schema_migrations"');
    },
    async transaction(run) {
      await client.query("BEGIN");
      try {
        const result = await run();
        await client.query("COMMIT");
        return result;
      } catch (err) {
        /* A statement that failed has already aborted the transaction, so this
           `ROLLBACK` is what gets the connection out of the failed state and
           back to something the bookkeeping write below can use. Without it
           every later query on this client answers "current transaction is
           aborted" and the dirty flag never lands. */
        await client.query("ROLLBACK");
        throw err;
      }
    },
  };
}

/** Where the database says it is, or `undefined` on one nothing has migrated. */
export async function currentVersion(driver: MigrationDriver): Promise<Version | undefined> {
  await driver.ensureTable();
  return driver.read();
}

/**
 * Bring a database to a version, and refuse to guess about a dirty one.
 *
 * Returns the migrations it acted on, so a caller can log each name as it goes
 * — which is what makes a failed deploy legible from `docker service logs`
 * alone.
 */
export async function applyMigrations(
  driver: MigrationDriver,
  migrations: Migration[],
  options: { to?: number } = {},
): Promise<Migration[]> {
  await driver.ensureTable();
  const at = await driver.read();

  if (at?.dirty) {
    throw new MigrationError(
      `the database is dirty at version ${at.version}: that migration started and did `
      + "not finish, so what the schema currently is nobody can say. Restore the "
      + "backup, or reverse that version by hand and clear the flag. Migrating "
      + "further would build on a shape that has no description.",
    );
  }

  const from = at?.version ?? 0;
  const highest = migrations.length ? migrations[migrations.length - 1]!.version : 0;
  const to = options.to ?? highest;

  if (to === from) return [];

  return to > from
    ? up(driver, migrations.filter((m) => m.version > from && m.version <= to))
    : down(driver, migrations, from, to);
}

async function up(driver: MigrationDriver, pending: Migration[]): Promise<Migration[]> {
  const done: Migration[] = [];
  for (const migration of pending) {
    await driver.write(migration.version, true);
    try {
      await driver.transaction(() => driver.exec(migration.up));
    } catch (err) {
      throw new MigrationError(
        `${migration.name} failed: ${(err as Error).message}. The database is now marked `
        + `dirty at version ${migration.version} and nothing further will be applied.`,
        { cause: err },
      );
    }
    await driver.write(migration.version, false);
    done.push(migration);
  }
  return done;
}

/**
 * In reverse, because each migration was built on the one below it.
 *
 * The version written after each step is the one BELOW the migration just
 * reversed, rather than the eventual target — so a down chain that fails
 * half-way leaves a version that describes the database rather than the
 * intention.
 */
async function down(
  driver: MigrationDriver,
  migrations: Migration[],
  from: number,
  to: number,
): Promise<Migration[]> {
  const reversing = migrations
    .filter((m) => m.version > to && m.version <= from)
    .sort((a, b) => b.version - a.version);

  const done: Migration[] = [];
  for (const migration of reversing) {
    const below = migrations
      .filter((m) => m.version < migration.version)
      .reduce((max, m) => Math.max(max, m.version), 0);

    await driver.write(migration.version, true);
    try {
      await driver.transaction(() => driver.exec(migration.down));
    } catch (err) {
      throw new MigrationError(
        `${migration.downName} failed: ${(err as Error).message}. The database `
        + `is now marked dirty at version ${migration.version}.`,
        { cause: err },
      );
    }
    /* THE HIGHEST MIGRATION STILL APPLIED, which is `below` and never the
       target. `Math.max(below, to)` was wrong and invisible: with a chain of
       1, 2, 5 and `{to: 3}` it recorded version 3, a version no migration has
       — and every caller today passes 0, where the two agree.

       BELOW THE CHAIN IS NO ROW, NOT VERSION ZERO. golang-migrate writes
       nothing for its nil version, and a `version = 0` row would read to it as
       "version 0 has been applied" — a claim about a migration that does not
       exist, since this chain starts at 1. */
    if (below === 0) await driver.clear();
    else await driver.write(below, false);
    done.push(migration);
  }
  return done;
}
