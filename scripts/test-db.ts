#!/usr/bin/env tsx
/**
 * A throwaway database for the tests, built by the migration chain, on whichever
 * adapter is configured.
 *
 * THE TESTS USED TO RUN AGAINST data/khipu.db. That is a real bank history,
 * and the importer test genuinely writes — it commits an import so it can
 * check that a re-import reports the rows as already present. It cleaned up
 * afterwards by `DELETE FROM accounts WHERE id LIKE '__test_source__-%'`,
 * which stopped matching the moment account ids became surrogate UUIDs. The
 * fixture rows survived into the real database and the next run then read
 * them as pre-existing, so the failure surfaced as a confusing assertion
 * rather than as "your tests are writing to your finances".
 *
 * IT IS BUILT BY THE MIGRATIONS RATHER THAN BY `drizzle-kit push`, AND THE
 * DIFFERENCE IS WHAT THE SUITE CAN SEE. A push applies the declaration
 * directly, so the chain was never executed by anything a developer runs — a
 * migration could be broken, or missing entirely, and every one of the 1725
 * tests would still pass against a database built from `schema.ts`. That is
 * the `categories.parent_id` shape again: fifteen hundred tests green against
 * a schema production does not have.
 *
 * Now a broken migration fails the suite on the first command it runs, and
 * `migrations:check` covers the opposite drift — a declaration that has moved
 * ahead of the chain.
 *
 * Rebuilt every run, so it can never drift from the chain and can never hold
 * anything worth keeping.
 *
 * ---------------------------------------------------------------------------
 * AND SINCE khipu-private#142 IT BUILDS EITHER STORE, CHOSEN BY THE SAME VARIABLE THE APP
 * USES. That is the acceptance criterion "any existing test can be run against
 * either adapter by setting one environment variable" applied to the one thing
 * that would otherwise need a second command: the store the tests run against.
 * `DATABASE_ADAPTER` is read through `resolveDatabaseConfig`, so a
 * half-configured environment is refused here exactly as the app refuses it.
 *
 * EACH ADAPTER IS IMPORTED DYNAMICALLY, INSIDE ITS BRANCH. This script is where
 * that costs the least and says the most: a static `import Database from
 * "better-sqlite3"` at the top would load a native module in order to build a
 * Postgres store, which is the smaller version of exactly what khipu-private#135's story 12
 * is about. It is also how the application does it.
 *
 * WHAT ISOLATION MEANS ON EACH SIDE, WHICH IS THE ONE DESIGN DECISION HERE.
 *
 * On SQLite it is a FILE PER RUN, and the reason the suite is fast is that this
 * costs nothing: delete three files, create one, apply the chain.
 *
 * On Postgres it is the `public` SCHEMA PER RUN — dropped and recreated in the
 * configured database. Three options were on the table.
 *
 *   A DATABASE PER RUN is the closest analogue and was rejected. `CREATE
 *   DATABASE` cannot run inside a transaction and cannot run from a connection
 *   to the database being created, so it needs a second connection to a
 *   MAINTENANCE database the run does not own — and it needs the role to hold
 *   `CREATEDB`, which an application role in a self-hosted deployment has no business holding.
 *   `src/db/__live__/postgres.test.ts` does take this route, and correctly: its
 *   whole subject is a chain that drops all 42 tables, so it must not be
 *   pointed at a database anybody is developing against. This script is pointed
 *   at one on purpose.
 *
 *   A TRUNCATE BETWEEN FILES was rejected for two reasons, and the second one
 *   is the disqualifying one. It cannot reset a sequence, so ids would climb
 *   across a run and any test asserting an id would pass alone and fail in the
 *   suite. And it would give POSTGRES a cleaner store than SQLITE has — the
 *   SQLite suite shares one file across all fifty files and accumulates — so
 *   the two adapters would be running the same assertions against different
 *   isolation, which is the one thing a parity suite must not do.
 *
 *   DROPPING `public` is what is left, and it happens to be the exact analogue:
 *   the whole namespace goes, so the 42 tables, the 25 sequences and the view go
 *   with it, and the chain rebuilds them. One statement, one connection, no
 *   elevated privilege, and the same accumulate-across-files semantics SQLite
 *   has.
 * --------------------------------------------------------------------------- */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolveDatabaseConfig, describeDatabaseConfig } from "../src/db/config";
import { applyMigrations, migrationsIn } from "../src/db/migrate";

const SQLITE_PATH = ".tmp/test.db";
const CHAIN = { sqlite: "migrations/sqlite", postgres: "migrations/postgres" } as const;

const config = resolveDatabaseConfig();

/* ---------------------------------------------------------------------------
   THE SQLITE PATH IS THE CONSTANT ABOVE AND EMPHATICALLY NOT `config.path`.

   Nearly written the other way, and it would have destroyed the real financial
   database on the first run. `npm run test:unit` is
   `tsx scripts/test-db.ts && KHIPU_DB=.tmp/test.db tsx --test …` — the variable
   is set for the TEST PROCESS and not for this script, so
   `resolveDatabaseConfig()` here answers with the default, which is
   `./data/khipu.db`. This script's first act is `rmSync` on that path.

   And the refusal in `src/db/index.ts` would not have caught it: that one fires
   on `NODE_TEST_CONTEXT`, which Node sets for the test runner and not for a
   script under `tsx`. It is the same shape as the trap AGENTS.md records about
   `scripts/crypto-price-check.ts` acquiring a static import of `@/db` and
   syncing prices into the live database twice before anyone looked.

   So the store this script builds is a constant, as it was before khipu-private#142 gave
   the script a second branch. `config` is consulted for the ADAPTER and, on the
   Postgres side, for the connection — never for where SQLite goes.
--------------------------------------------------------------------------- */

async function sqliteStore(path: string): Promise<number> {
  const [{ default: Database }, { sqliteDriver }] = await Promise.all([
    import("better-sqlite3"),
    import("../src/db/migrate"),
  ]);

  mkdirSync(".tmp", { recursive: true });
  // The `-wal` and `-shm` siblings too: a stale WAL against a fresh database
  // file is a database that appears to hold the previous run's rows.
  for (const f of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(f)) rmSync(f);

  const db = new Database(path);
  /* The one pragma that matters for a test store: the suite asserts cascade
     behaviour, and SQLite does not enforce a foreign key unless asked. */
  db.pragma("foreign_keys = ON");

  const applied = await applyMigrations(sqliteDriver(db), migrationsIn(CHAIN.sqlite));
  db.close();
  return applied.length;
}

async function postgresStore(): Promise<number> {
  const [{ withPostgresClient }, { pgDriver }] = await Promise.all([
    import("../src/db/pg"),
    import("../src/db/migrate"),
  ]);

  return withPostgresClient(async (client) => {
    /* THE WHOLE NAMESPACE, WHICH IS THE POINT — see the header. `CASCADE` takes
       the 42 tables, their 25 sequences, the view, and `schema_migrations`
       itself, so the chain below starts from genuinely nothing rather than from
       "no tables but a version row claiming otherwise".

       `AUTHORIZATION CURRENT_USER` ON THE RECREATE, because from Postgres 15 a
       freshly created `public` is owned by whoever created it and does not carry
       the database owner's grants. Omitting it works when the connecting role is
       the same one either way, which it is under `compose.yaml` and is not
       guaranteed to be in a self-hosted deployment. */
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public AUTHORIZATION CURRENT_USER");

    const applied = await applyMigrations(pgDriver(client), migrationsIn(CHAIN.postgres));
    return applied.length;
  }, config);
}

/* ---------------------------------------------------------------------------
   WHAT THIS SCRIPT DOES TO A POSTGRES IS `DROP SCHEMA public CASCADE`, AND IT
   WILL NOT DO IT QUIETLY OR TO A DATABASE NOBODY NAMED.

   `withPostgresClient` refuses a TEST RUN that has not opted in. This is not a
   test run — it is a script, so `NODE_TEST_CONTEXT` is unset and that guard does
   not fire at all. So the opt-in is asked for here, explicitly.

   AND THE OPT-IN HAS TO NAME A NON-DEFAULT TARGET, which is the part review
   found missing. `KHIPU_TEST_POSTGRES=1` used to be enough for any database, so

       DATABASE_NAME=khipu_141 npm run test:pg

   would have dropped every table in `khipu_141` — which at the time of writing
   held the verified migration of a real multi-year financial history,
   and is what another change rests on. One keystroke from `khipu_142`. The
   compose database got a warning and every other operator-named database got
   nothing.

   IT IS NOT A HEURISTIC, DELIBERATELY. `src/db/pg.ts` makes the case at length:
   "Refuse anything that looks like production needs a definition of production,
   and every definition available here — not localhost, not 127.0.0.1, no `test`
   in the database name — is a guess that is wrong in one direction or the
   other." So nothing here inspects the name for how dangerous it looks. The
   rule is only about AGREEMENT: the default target needs no argument, and any
   other target has to be named twice, in the same command, by somebody who
   typed both. `DATABASE_NAME=x` alone is one typo; `KHIPU_TEST_POSTGRES=x
   DATABASE_NAME=x` is a sentence.

   AND IT SAYS WHAT IS THERE BEFORE IT GOES. A count of the tables and the rows
   about to be dropped, printed first — because the failure this is guarding
   against is not somebody who does not know the rule, it is somebody who has
   the wrong database on the end of a command they have run twenty times.
--------------------------------------------------------------------------- */

/** What `npm run test:pg` sets to say a run may rebuild a Postgres store. */
const TEST_OPT_IN = "KHIPU_TEST_POSTGRES";

async function refusePostgresWithoutNamedOptIn(): Promise<void> {
  const { composeDatabase, defaultTestDatabase } = await import("./compose-postgres");
  const target = process.env.DATABASE_NAME;
  const optIn = process.env[TEST_OPT_IN];
  const isDefault = target !== undefined && target === defaultTestDatabase();

  if (!optIn) {
    console.error(
      `Refusing to rebuild a Postgres test store without ${TEST_OPT_IN}.\n`
      + `The configuration says ${describeDatabaseConfig(config)}, and what this script does\n`
      + "to it is DROP SCHEMA public CASCADE — every table, every sequence, every row.\n"
      + "Unlike SQLite there is no throwaway-Postgres convention to fall back on, so a run\n"
      + "that was not told which server is safe is assumed to be pointed at a real one.\n"
      + "Use `npm run test:pg`, which sets it, or unset DATABASE_ADAPTER to build the\n"
      + "SQLite store instead.",
    );
    process.exit(1);
  }

  if (!isDefault && optIn !== target) {
    console.error(
      `Refusing to drop the public schema of ${target}.\n\n`
      + `${TEST_OPT_IN}=${optIn} says a test run may reach this server, and that is enough\n`
      + `for the default target (${defaultTestDatabase()}). It is not enough for a database\n`
      + "somebody named by hand, because this script drops every table in it and\n"
      + `"${target}" is one keystroke away from a database that matters — `
      + `${composeDatabase()} is on\nthis server, and so is anything else somebody migrated `
      + "into it.\n\nName it twice if you mean it:\n\n"
      + `    ${TEST_OPT_IN}=${target} DATABASE_NAME=${target} npm run test:pg\n\n`
      + "There is deliberately no rule here about which names look safe — see the block\n"
      + "comment above, and `src/db/pg.ts` for the longer version of why guessing at\n"
      + "that is worse than asking.",
    );
    process.exit(1);
  }
}

/**
 * What is about to be destroyed, in the plainest terms available.
 *
 * `pg_stat_user_tables.n_live_tup` is the planner's estimate rather than a
 * `count(*)` — it is free, and a `count(*)` across 42 tables to print a warning
 * would be the slowest thing this script does. Labelled as approximate, because
 * a figure this app presents without saying where it came from is the thing
 * AGENTS.md spends a section on.
 */
async function announceWhatGoes(): Promise<void> {
  const { withPostgresClient } = await import("../src/db/pg");
  const { tables, rows } = await withPostgresClient(async (client) => {
    const { rows: [row] } = await client.query<{ tables: string; rows: string }>(
      "SELECT count(*)::int AS tables, coalesce(sum(n_live_tup), 0)::bigint AS rows "
      + "FROM pg_stat_user_tables WHERE schemaname = 'public'",
    );
    return { tables: Number(row?.tables ?? 0), rows: Number(row?.rows ?? 0) };
  }, config);

  console.log(
    `# DROP SCHEMA public CASCADE on ${process.env.DATABASE_NAME}: `
    + `${tables} table${tables === 1 ? "" : "s"}, about ${rows.toLocaleString("en-GB")} `
    + `row${rows === 1 ? "" : "s"} (planner estimate) — all of it.`,
  );
}

if (config.adapter === "postgres") {
  await refusePostgresWithoutNamedOptIn();
  await announceWhatGoes();
}

const applied = config.adapter === "postgres"
  ? await postgresStore()
  : await sqliteStore(SQLITE_PATH);

const where = config.adapter === "postgres"
  ? `${describeDatabaseConfig(config)} (schema public, rebuilt)`
  : SQLITE_PATH;

console.log(
  `test database ready at ${where} — ${applied} migration${applied === 1 ? "" : "s"} applied.`,
);
