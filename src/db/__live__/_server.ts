/**
 * Reaching the local compose Postgres from a live test, and knowing when not to.
 *
 * WHY THIS IS A MODULE AND NOT COPIED INTO EACH TEST FILE. There are now two
 * files that need a scratch database on the development Postgres, and the
 * logic for getting one is the subtle part of both: which host to dial, which
 * failures mean "no server" and which mean "the wrong server", and the
 * create-drop dance that `CREATE DATABASE` cannot do inside a transaction. A
 * second copy of that would drift, and the direction it drifts is towards
 * skipping — which is the one outcome that must never be reached by accident,
 * because a skipped live test is the only coverage the production adapter has.
 *
 * NOT IN A `__tests__` DIRECTORY AND NOT NAMED `*.test.ts`, so neither
 * `npm run test:unit` nor `npm run test:pg` collects it as a suite. It is
 * infrastructure for the files beside it.
 *
 * "NO SERVER" AND "THE SERVER SAID NO" ARE DIFFERENT ANSWERS, and this is the
 * rule the whole file exists to hold. A refused SOCKET skips: a laptop with
 * Docker switched off is a legitimate state, and a test that goes red there is
 * a test somebody deletes. A server that is ANSWERING and rejecting the
 * connection FAILS: `28P01` (bad password), `3D000` (no such database), a
 * missing role — none of those is an absent server, and all of them mean the
 * compose file and these suites have drifted apart.
 *
 * That distinction was a bug once. The first version skipped on ANY connection
 * failure, which made the suite unable to fail in the case it exists for: a
 * wrong compose password skipped everything INCLUDING the wrong-password test,
 * so the suite reported success for the exact misconfiguration it was written
 * to detect.
 */
import { Client } from "pg";
import { composePostgres } from "../../../scripts/compose-postgres";
import { resolveDatabaseConfig, type DatabaseConfig } from "@/db/config";
import { identifier } from "@/db/copy";
import { describePostgresTarget } from "@/db/pg";

/* ---------------------------------------------------------------------------
   The defaults come out of `compose.yaml`, and they are read in ONE place.

   THIS FILE USED TO PARSE THE COMPOSE FILE ITSELF, with its own regexes, and
   `scripts/compose-postgres.ts` grew a second copy for the test commands — so
   for a while there were two readers of the same four values, which is the
   exact failure the original comment here warned about one level up. They are
   now one reader, imported from `scripts/` deliberately: defaulting a
   connection is right for test infrastructure and wrong for the application,
   and `src/db/config.ts` refuses to invent a host for precisely that reason.
--------------------------------------------------------------------------- */
export const COMPOSE_DEFAULTS = composePostgres();

export const MAINTENANCE = process.env.DATABASE_NAME ?? COMPOSE_DEFAULTS.database;

/**
 * The environment for one database, resolved through the real resolver.
 *
 * `resolveDatabaseConfig` rather than a hand-built object, so that the
 * password-file branch — the one Swarm and Kubernetes take and the one
 * `compose.yaml` exists to exercise — is the branch a live test runs too. A
 * fixture that built its own `{ password: secret(...) }` would leave the file
 * read untested against anything.
 *
 * DEFAULTED RATHER THAN REQUIRED, which is the opposite of what the
 * application does and is right for a test: `src/db/config.ts` refuses to
 * invent a host because a connection nobody wrote down is the failure it
 * exists to prevent, whereas a test command needing five environment
 * variables before it says anything is a command nobody runs.
 */
export function environment(database: string): Record<string, string> {
  // A DSN in the environment wins outright, because mixing the two forms is a
  // startup error and the resolver would refuse the combination.
  if (process.env.DATABASE_DSN) {
    return { DATABASE_ADAPTER: "postgres", DATABASE_DSN: process.env.DATABASE_DSN };
  }
  const env: Record<string, string> = {
    DATABASE_ADAPTER: "postgres",
    DATABASE_HOST: process.env.DATABASE_HOST ?? COMPOSE_DEFAULTS.host,
    DATABASE_PORT: process.env.DATABASE_PORT ?? COMPOSE_DEFAULTS.port,
    DATABASE_NAME: database,
    DATABASE_USERNAME: process.env.DATABASE_USERNAME ?? COMPOSE_DEFAULTS.user,
  };
  if (process.env.DATABASE_PASSWORD) env.DATABASE_PASSWORD = process.env.DATABASE_PASSWORD;
  else {
    env.DATABASE_PASSWORD_FILE =
      process.env.DATABASE_PASSWORD_FILE ?? COMPOSE_DEFAULTS.passwordFile;
  }
  return env;
}

/** Narrow a config that is a Postgres one by construction. */
export function connectionOf(config: DatabaseConfig) {
  if (config.adapter !== "postgres") throw new Error("not a postgres configuration");
  return config.connection;
}

/** A single client, because `CREATE DATABASE` cannot run inside a transaction. */
export function clientFor(config: DatabaseConfig): Client {
  const c = connectionOf(config);
  return c.kind === "dsn"
    ? new Client({ connectionString: c.dsn, connectionTimeoutMillis: 5000 })
    : new Client({
      host: c.host, port: c.port, database: c.database, user: c.user,
      password: c.password.reveal(), connectionTimeoutMillis: 5000,
    });
}

/** Errno codes that mean nothing is listening. Everything else is an answer. */
const NOTHING_LISTENING = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
]);

/** `pg`'s own connect timeout, which carries a message and no code. */
const TIMED_OUT = /timeout expired/i;

/**
 * Build a scratch database, or say why there is nothing to test against.
 *
 * Returns a reason to SKIP. It THROWS when the server is reachable and
 * refusing, which fails the calling file.
 *
 * Call it at module scope with a top-level await, so the skip reason is known
 * before the first `test()` is declared — `node:test` wants a skip as an
 * option on the test, and a run that decided to skip from inside the body
 * would report as a pass.
 */
export async function prepareScratch(scratch: string): Promise<string | undefined> {
  /* THE OPT-IN IS CHECKED HERE, because this function reaches a server WITHOUT
     going through `withPostgresClient` — `CREATE DATABASE` cannot run inside a
     transaction, so it needs a client of its own and therefore bypasses the
     guard in `@/db/pg`. Running a live file directly with `npx tsx --test`
     would otherwise create and drop a database on whatever server the shell
     happens to be pointing at. */
  if (!process.env.KHIPU_TEST_POSTGRES) {
    return "KHIPU_TEST_POSTGRES is not set, so nothing here may reach a server. "
      + 'Run "npm run test:pg".';
  }
  const adminConfig = resolveDatabaseConfig(environment(MAINTENANCE));
  const admin = clientFor(adminConfig);
  const target = describePostgresTarget(connectionOf(adminConfig));
  try {
    await admin.connect();
  } catch (err) {
    const error = err as Error & { code?: string };
    if ((error.code && NOTHING_LISTENING.has(error.code)) || TIMED_OUT.test(error.message)) {
      return `no Postgres answering at ${target}: ${error.message}. Run "npm run pg:up".`;
    }
    /* Answering and refusing. Not skipped, because the compose file and these
       suites disagreeing is a defect in the repository rather than a missing
       daemon — and skipping would hide the wrong-password test, which is the
       one test that exists to catch precisely this. */
    throw new Error(
      `the Postgres at ${target} is answering and refused this connection: ${error.message}`
      + `${error.code ? ` (${error.code})` : ""}. That is a broken configuration rather than an `
      + "absent server, so these tests fail rather than skip. Check that compose.yaml, "
      + "docker/postgres-password.dev and any DATABASE_* variables in your shell agree — "
      + "`docker compose down -v && npm run pg:up` rebuilds the volume from the compose file.",
      { cause: err },
    );
  }
  try {
    /* Dropped first, because a previous run that died half way through leaves
       a populated scratch database and the assertions are about what the
       chain builds from NOTHING. */
    /* QUOTED THROUGH `identifier`, WHICH MATTERS MORE HERE THAN ANYWHERE ELSE
       IN THE REPOSITORY. This was a file-local constant before it was a
       parameter, and widening it made an unguarded name flow into
       `DROP DATABASE ... WITH (FORCE)` on a development server whose REAL
       databases sit one underscore away from the scratch ones. `identifier`
       refuses anything that is not a bare name, so a caller cannot smuggle a
       second statement or a wildcard past it. */
    await admin.query(`DROP DATABASE IF EXISTS ${identifier(scratch)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${identifier(scratch)}`);
    return undefined;
  } catch (err) {
    return `could not create ${scratch}: ${(err as Error).message}`;
  } finally {
    await admin.end();
  }
}

/** Remove a scratch database. Safe to call when it was never created. */
export async function dropScratch(scratch: string): Promise<void> {
  const admin = clientFor(resolveDatabaseConfig(environment(MAINTENANCE)));
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${identifier(scratch)} WITH (FORCE)`);
  await admin.end();
}
