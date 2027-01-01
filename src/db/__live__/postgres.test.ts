import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { composeDatabase } from "../../../scripts/compose-postgres";
import { resolveDatabaseConfig } from "@/db/config";
import { applyMigrations, currentVersion, migrationsIn, pgDriver } from "@/db/migrate";
import {
  DatabaseConnectionError,
  endPostgresPool,
  postgresSchemaVersion,
  withPostgresClient,
} from "@/db/pg";
import { dropScratch, environment, MAINTENANCE, prepareScratch } from "./_server";

/* ---------------------------------------------------------------------------
   The Postgres chain, applied to a real Postgres.

       npm run pg:up && npm run test:pg

   WHY THIS IS NOT IN A `__tests__` DIRECTORY AND NOT IN `npm run test:unit`.
   ADR-0004 says CI never tests Postgres, deliberately: a container in the test
   loop was judged too much machinery for too little return at one user, and
   the loop that runs hundreds of times a day must not need a daemon. The unit
   suite's glob only reaches `__tests__` directories, so this one is outside it
   on purpose and has its own command.

   AND IT SKIPS RATHER THAN FAILS WHEN THERE IS NO SERVER. A test that goes red
   on a laptop with Docker switched off is a test somebody deletes, and the
   thing they delete is the only coverage the production adapter has. Any
   connection failure at all skips — including a wrong password, because the
   likeliest cause of that is somebody else's Postgres on 5432 rather than a
   defect in this repo.

   WHAT IT IS ACTUALLY FOR. Until this file ran, `migrations/postgres/` had
   never been executed by anything: its own header said so. Two things about it
   were unknowable from static analysis.

   ONE, THE VIEW BODY. `transaction_allocations` is a `UNION ALL` of two
   branches, and Postgres resolves a union's column types at `CREATE VIEW`
   while SQLite does not look at the body at all. A branch pairing a `text`
   column against an `integer` one, or a `COALESCE` over columns of different
   types, fails at creation on Postgres and passes silently on SQLite.
   Asserting the view ANSWERS A SELECT is what proves Postgres accepted it.

   TWO, THE DOWN MIGRATION. 42 `DROP TABLE ... CASCADE` statements, and 25 of
   those tables own a sequence behind a `serial` primary key. A sequence left
   behind is invisible — nothing queries it, no row count changes — until the
   next `CREATE TABLE` of that name fails on an object that already exists, or
   worse, succeeds and inherits a sequence that is not where it should be.

   IT RUNS AGAINST A SCRATCH DATABASE, NEVER THE ONE BEING DEVELOPED AGAINST.
   The whole point of these tests is applying and then REVERSING a chain that
   drops all 42 tables; pointed at the compose `khipu` database it would be a
   `npm run test:pg` that quietly deletes a morning's work. So it creates its
   own database and drops it afterwards, and the assertions below about an
   empty schema are only safe because of that.
--------------------------------------------------------------------------- */

const CHAIN = "migrations/postgres";

/**
 * The database this file creates, drops, and owns entirely.
 *
 * DERIVED FROM THE TARGET DATABASE RATHER THAN A CONSTANT, so that two runs
 * against two different databases on one server do not fight over one scratch
 * name. It was `khipu_live_test` for everybody, which is fine with one checkout
 * and is a `DROP DATABASE ... WITH (FORCE)` landing under another run's feet
 * the moment there are two — and the assertions here are about what the chain
 * builds from NOTHING, so a scratch database somebody else is populating fails
 * this file rather than theirs.
 */
const SCRATCH = `${process.env.DATABASE_NAME ?? composeDatabase()}_live`;

/* ---------------------------------------------------------------------------
   Where to connect, and whether there is anything to connect to.

   BOTH LIVE FILES SHARE THIS, in `./_server.ts`: which host to dial, which
   failures mean "no server" and which mean "the wrong server", and the
   create-drop dance `CREATE DATABASE` needs a client of its own for. A second
   copy of that logic would drift, and the direction it drifts is towards
   skipping — the one outcome that must never be reached by accident, because a
   skipped live test is the only coverage the production adapter has.
--------------------------------------------------------------------------- */

const scratchConfig = resolveDatabaseConfig(environment(SCRATCH));

const skip = await prepareScratch(SCRATCH);
if (skip) console.log(`# postgres tests skipped — ${skip}`);

test.after(async () => {
  await endPostgresPool();
  if (skip) return;
  await dropScratch(SCRATCH);
});

/** One count of everything the chain is supposed to create, and then remove. */
async function shape() {
  return withPostgresClient(async (client) => {
    const { rows } = await client.query(`
      SELECT
        (SELECT count(*) FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            AND table_name <> 'schema_migrations')        AS tables,
        (SELECT count(*) FROM information_schema.views
          WHERE table_schema = 'public')                  AS views,
        (SELECT count(*) FROM pg_sequences
          WHERE schemaname = 'public')                    AS sequences,
        (SELECT count(*) FROM pg_constraint c
           JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'public' AND c.contype = 'f') AS foreign_keys
    `);
    const row = rows[0] as Record<string, string>;
    return {
      tables: Number(row.tables),
      views: Number(row.views),
      sequences: Number(row.sequences),
      foreignKeys: Number(row.foreign_keys),
    };
  }, scratchConfig);
}

const top = () => migrationsIn(CHAIN).at(-1)!.version;

/* -- Up -------------------------------------------------------------------- */

test("THE POSTGRES CHAIN APPLIES TO AN EMPTY DATABASE and lands at the top, not dirty", { skip }, async () => {
  const migrations = migrationsIn(CHAIN);

  const applied = await withPostgresClient(
    (client) => applyMigrations(pgDriver(client), migrations),
    scratchConfig,
  );

  assert.deepEqual(applied.map((m) => m.name), migrations.map((m) => m.name));

  const at = await withPostgresClient((client) => currentVersion(pgDriver(client)), scratchConfig);
  assert.deepEqual(at, { version: top(), dirty: false });
});

test("and it built 53 tables, their sequences and their foreign keys", { skip }, async () => {
  /* Asserted as four numbers rather than compared against SQLite at runtime,
     because `schema:parity` already compares the two DECLARATIONS statically
     and in both directions. What was unknown here is whether the Postgres
     FILE produces what the Postgres declaration says, and these four counts
     are the cheapest signal that a `CREATE TABLE` or an `ALTER TABLE ADD
     CONSTRAINT` went missing between the two. */
  assert.deepEqual(await shape(), {
    tables: 53,
    views: 1,
    // One per `serial` primary key. ADR-0004 counted 25 of 42; ADR-0008's
    // `health_scores` made it 26 of 43; ADR-0010 and khipu-private#235 added api_audit, personal_access_tokens,
    // idempotency_keys and staged_imports (migrations 4-8): 27 of 48, 73 FKs; `user_identities` (khipu-private#304, migration 14) makes 49 and 74; `link_intents` (khipu-private#310, migration 15) makes 50 and 75.
    // Dropping `financing_events`, `advice` and `ai_calls` (migrations 41, 43 and 45, #170)
    // takes it to 26, the number `EXPECTED_SEQUENCES` in `src/db/copy.ts` carries.
    sequences: 26,
    // The App Session tables (migration 46, ADR-0045) add four foreign keys and no sequence.
    foreignKeys: 79,
  });
});

test("THE VIEW BODY PARSES, which is the one thing SQLite could never have told us", { skip }, async () => {
  /* Postgres resolves a `UNION ALL`'s branch types at `CREATE VIEW`; SQLite
     does not look at the body until somebody queries it. So a view pairing a
     `text` column against an `integer` one across the union creates happily
     on SQLite and fails here — and `transaction_allocations` is a union of two
     sixteen-column branches with a `COALESCE` across three subqueries in two
     of those columns.

     ANSWERING A SELECT IS THE ASSERTION. `CREATE VIEW` having succeeded is
     most of it, but a query is what proves the columns resolved to types a
     reader can actually ask for. */
  const rows = await withPostgresClient(async (client) => {
    const result = await client.query("SELECT * FROM transaction_allocations LIMIT 1");
    return result.rows;
  }, scratchConfig);

  assert.deepEqual(rows, [], "the scratch database has no transactions, so the view has no rows");
});

test("THE APP REPORTS THE VERSION IT FINDS, through the pool rather than by reading the files", { skip }, async () => {
  /* This is the call behind `GET /internal/db`. Reading the highest version in
     `migrations/postgres/` would report what the image SHIPS, which is known
     at build time and cannot be wrong; this reports what somebody actually
     applied, which is the number that differs when a deploy skipped the
     migration job. */
  assert.deepEqual(await postgresSchemaVersion(scratchConfig), { version: top(), dirty: false });
});

/* ---------------------------------------------------------------------------
   And the same two entry points the app actually exposes, on Postgres.

   `postgresSchemaVersion` above proves the DRIVER reads the table. This proves
   the APP reports it: `schemaVersion()` out of `@/db`, and `GET /internal/db`,
   which are the two things the acceptance criterion names and the two things
   that would have gone on working if either had been deleted.

   IT HAS TO CONFIGURE THE ENVIRONMENT BEFORE IMPORTING, because `@/db`
   resolves its configuration at module scope — that is the whole reason
   `AGENTS.md` warns about scripts acquiring a static import of it. So the
   variables are set, then the module is imported dynamically, and the pool is
   ended first so the one it builds is the one these assertions are about.
--------------------------------------------------------------------------- */

/** A DSN names one database, and this file's is a scratch one it just created. */
const viaEnv = skip
  ?? (process.env.DATABASE_DSN
    ? "DATABASE_DSN names a specific database, and these two go through @/db's own resolver"
    : undefined);

test("THE APP'S OWN ENTRY POINTS REPORT THE VERSION, not just the driver underneath them", { skip: viaEnv }, async () => {
  const env = environment(SCRATCH);
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  await endPostgresPool();
  Object.assign(process.env, env);

  try {
    const module = await import("@/db");
    assert.equal(module.adapter, "postgres");
    assert.deepEqual(await module.schemaVersion(), { version: top(), dirty: false });

    const { GET } = await import("@/app/internal/db/route");
    const response = await GET();
    assert.deepEqual(await response.json(), {
      adapter: "postgres",
      schemaVersion: top(),
      dirty: false,
    });
    assert.equal(response.headers.get("cache-control"), "no-store");

    /* AND THE ABSENCE IS REAL AGAINST A REAL POSTGRES. This used to assert that
       `module.db.select` THREW: there was a SQLite query builder on `@/db` that
       275 synchronous call sites read, so under Postgres it had to exist while
       being unable to answer. khipu-private#149 moved every one of those onto the repository
       port and the connection into `src/storage/sqlite/client.ts`, so what is
       asserted here is the field's absence rather than its refusal.

       WHY IT IS WORTH ASSERTING HERE AT ALL, when `db-config.test.ts` asserts
       the same thing: everywhere else the "connection" is a configuration
       object, and here the pool is live and the database is migrated. This is
       the one place the claim is made against a server that could have answered.
       `scope.store` is what answers on this adapter, and
       `src/storage/__tests__/store-parity.test.ts` asserts it against this same
       server. */
    assert.ok(!("db" in module), "`@/db` exports a query builder again");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("re-running the chain applies nothing, so a migration job is safe to repeat", { skip }, async () => {
  /* The job runs on every deploy. If "already up to date" were not a no-op it
     would fail on `relation already exists` and mark the database dirty at
     version 1 — a state that needs hand surgery to leave. This is also where
     the `bigint`-as-a-string conversion earns its keep: an unconverted version
     makes `to === from` false and sends the applier DOWN the chain. */
  const applied = await withPostgresClient(
    (client) => applyMigrations(pgDriver(client), migrationsIn(CHAIN)),
    scratchConfig,
  );

  assert.deepEqual(applied, []);
  const at = await withPostgresClient((client) => currentVersion(pgDriver(client)), scratchConfig);
  assert.equal(at?.version, top());
});

/* -- Down ------------------------------------------------------------------ */

test("AND THE DOWN MIGRATION LEAVES NOTHING BEHIND — including all 26 sequences", { skip }, async () => {
  /* The sequences are the half nobody would notice. `DROP TABLE ... CASCADE`
     is supposed to take a sequence owned by a `serial` column with it, and if
     it does not then the next `CREATE TABLE` either fails on an object that
     already exists or succeeds against a sequence sitting at a value from the
     previous life of that table. Neither is visible in a row count. */
  await withPostgresClient(
    (client) => applyMigrations(pgDriver(client), migrationsIn(CHAIN), { to: 0 }),
    scratchConfig,
  );

  assert.deepEqual(await shape(), { tables: 0, views: 0, sequences: 0, foreignKeys: 0 });

  /* And below the chain is NO ROW rather than version 0, which is
     golang-migrate's nil version — a `version = 0` row would read to it as a
     claim that version 0 has been applied, and this chain starts at 1. */
  const at = await withPostgresClient((client) => currentVersion(pgDriver(client)), scratchConfig);
  assert.equal(at, undefined);
});

/* -- The failure an operator sees ------------------------------------------ */

test("A WRONG PASSWORD NAMES THE HOST AND DATABASE AND NEVER THE PASSWORD", { skip }, async () => {
  /* The unit suite asserts this for a refused SOCKET, which is the case it can
     reach with no server. This is the other one, and it is the one that
     actually happens: a stale credential against a Postgres that is up and
     answering. `pg` reports it as `password authentication failed for user
     "khipu"` — a message with no host and no database in it, which cannot
     distinguish a stale password from an app pointed at the wrong server. */
  const wrong = "definitely-not-the-compose-password";
  const base = environment(MAINTENANCE);
  const config = resolveDatabaseConfig({
    DATABASE_ADAPTER: "postgres",
    DATABASE_HOST: base.DATABASE_HOST ?? "127.0.0.1",
    DATABASE_PORT: base.DATABASE_PORT ?? "5432",
    DATABASE_NAME: MAINTENANCE,
    DATABASE_USERNAME: base.DATABASE_USERNAME ?? "khipu",
    DATABASE_PASSWORD: wrong,
  });

  // The pool is a singleton, so the good one has to go before a bad one exists.
  await endPostgresPool();

  const err = await withPostgresClient(async () => "connected", config)
    .then(() => undefined)
    .catch((e: unknown) => e as Error);
  await endPostgresPool();

  assert.ok(err, "a wrong password connected");
  assert.ok(err instanceof DatabaseConnectionError, `not a DatabaseConnectionError: ${err}`);
  assert.match(err.message, /password authentication failed/);
  assert.match(err.message, new RegExp(`/${MAINTENANCE}\\b`), "the message does not name the database");
  // The port from `compose.yaml`, not a literal — it is overridable, and a
  // test asserting 5432 against a server on 5433 asserts nothing.
  assert.match(err.message, new RegExp(`:${base.DATABASE_PORT}\\b`),
    "the message does not name the host and port");

  /* EVERY RENDERING OF IT, not just the message. An error is logged whole at
     least as often as it is read: `console.error(err)` prints the stack, a
     structured logger calls `JSON.stringify`, and Node's own uncaught handler
     uses `util.inspect`. The cause chain counts too — that is where `pg`'s own
     error, the one that saw the password, is kept. */
  for (const [how, text] of Object.entries({
    message: err.message,
    stack: err.stack ?? "",
    inspect: inspect(err, { depth: 8 }),
    json: JSON.stringify(err, Object.getOwnPropertyNames(err)),
    cause: inspect(err.cause, { depth: 8 }),
  })) {
    assert.ok(!text.includes(wrong), `the password reached err.${how}`);
  }
});
