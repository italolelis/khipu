/**
 * Where the compose Postgres is, read out of `compose.yaml` itself.
 *
 * THE THIRD COPY IS THE ONE THAT GOES STALE, and this module exists because
 * there were about to be three. `compose.yaml` sets the database, the user and
 * the password file; `.env.example` documents the same four values for an
 * operator to paste; `src/db/__live__/postgres.test.ts` needed them to know
 * where to connect, and `scripts/test-pg.ts` needs them for the same reason.
 * Four copies kept in step by a comment is how `docker compose up` ends up
 * serving a database the test commands cannot reach — and they would report
 * that as "no Postgres answering", which is the one thing they must not say
 * about a server that is running.
 *
 * SO THERE ARE TWO SOURCES AND ONE CHECK. `compose.yaml` is read here, because
 * it IS the thing being connected to. `.env.example` is compared against it by
 * `pg-pool.test.ts`, which needs no server, because it is documentation of the
 * same values rather than a second definition of them.
 *
 * PARSED SHALLOWLY AND ON PURPOSE. These are four scalars at known keys, and a
 * YAML dependency added for test infrastructure is a dependency in the
 * production lockfile. If this ever stops matching the file it fails loudly
 * rather than connecting somewhere unintended — the values are only ever used
 * to reach a server that then has to answer.
 *
 * IT LIVES IN `scripts/` RATHER THAN IN `src/`. Nothing the application ships
 * may know that a compose file exists: the app takes `DATABASE_DSN` or the
 * decomposed form and refuses to invent a host, which is the failure
 * `src/db/config.ts` exists to prevent. Defaulting is right for a test command
 * and wrong for a deployment, and the directory says which is which.
 */
import { readFileSync } from "node:fs";

const COMPOSE = "compose.yaml";

function composeValue(source: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(source)?.[1];
  if (!found) {
    throw new Error(
      `${COMPOSE} no longer says ${what}; scripts/compose-postgres.ts reads it for the `
      + "defaults the Postgres test commands connect with.",
    );
  }
  return found;
}

/**
 * What a test run's database is called when nobody said.
 *
 * NOT `POSTGRES_DB`, AND THAT IS THE MOST IMPORTANT LINE IN THIS FILE. The
 * Postgres store is rebuilt by dropping and recreating the `public` schema —
 * every table, every sequence, every row — so a default of `khipu` would make
 * `npm run test:pg`, typed once with no variables set, destroy the database the
 * developer had been working against all morning. `compose.yaml` says `khipu`
 * is the database to develop against; ADR-0004 says Postgres is "the store I
 * develop against locally". Those are the same database and it must not be
 * this one.
 *
 * A SUFFIX RATHER THAN A HEURISTIC ON THE WAY IN. `src/db/pg.ts` argues the
 * general case at length: "Refuse anything that looks like production needs a
 * definition of production, and every definition available here — not
 * localhost, not 127.0.0.1, no `test` in the database name — is a guess that is
 * wrong in one direction or the other." So nothing here inspects a name the
 * operator supplied. Naming `khipu` explicitly still works and still wipes it,
 * because somebody who typed it meant it, and `KHIPU_TEST_POSTGRES` is the
 * opt-in that says they did.
 */
const TEST_DATABASE_SUFFIX = "_test";

/** The four values `compose.yaml` defines, and the one it publishes on. */
export type ComposePostgres = {
  host: string;
  port: string;
  database: string;
  user: string;
  passwordFile: string;
};

/** The database `compose.yaml` initialises the server with. Never a test target. */
export function composeDatabase(): string {
  return composePostgres().database;
}

/**
 * The database `npm run test:pg` rebuilds when nobody names one.
 *
 * Exported so `scripts/test-db.ts` can tell the default target from a
 * hand-named one: the default needs no argument, and anything else has to be
 * named in the opt-in as well, because what happens to it is
 * `DROP SCHEMA public CASCADE`. That file carries the reasoning.
 */
export function defaultTestDatabase(): string {
  return `${composeDatabase()}${TEST_DATABASE_SUFFIX}`;
}

export function composePostgres(): ComposePostgres {
  const source = readFileSync(COMPOSE, "utf8");
  return {
    host: composeValue(source, /-\s*"([\d.]+):\d+:5432"/, "which interface it publishes on"),
    port: composeValue(source, /-\s*"[\d.]+:(\d+):5432"/, "which host port it publishes"),
    database: composeValue(source, /POSTGRES_DB:\s*(\S+)/, "POSTGRES_DB"),
    user: composeValue(source, /POSTGRES_USER:\s*(\S+)/, "POSTGRES_USER"),
    passwordFile: composeValue(source, /file:\s*\.\/(\S+)/,
      "which file the password secret comes from"),
  };
}

/**
 * The environment a Postgres test command should run with, defaults filled in.
 *
 * DEFAULTED RATHER THAN REQUIRED, WHICH IS THE OPPOSITE OF WHAT THE APPLICATION
 * DOES AND IS RIGHT FOR A TEST. `src/db/config.ts` refuses to invent a host
 * because a connection nobody wrote down is the failure it exists to prevent;
 * a test command that needs five environment variables before it says anything
 * is a command nobody runs. Anything already exported wins, so
 * `DATABASE_NAME=khipu_scratch npm run test:pg` is how a second database is
 * used without touching this file.
 *
 * A DSN IN THE ENVIRONMENT WINS OUTRIGHT AND IS NOT MERGED WITH ANYTHING.
 * `src/db/config.ts` treats the two connection forms as alternatives and
 * refuses the combination rather than resolving it — "a connection built half
 * from each reaches a host that is written down nowhere" — so adding a default
 * `DATABASE_HOST` beside somebody's `DATABASE_DSN` would not be a convenience,
 * it would be a startup error.
 */
export function composeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  database?: string,
): Record<string, string> {
  if (env.DATABASE_DSN) {
    return { DATABASE_ADAPTER: "postgres", DATABASE_DSN: env.DATABASE_DSN };
  }

  const compose = composePostgres();
  const resolved: Record<string, string> = {
    DATABASE_ADAPTER: "postgres",
    DATABASE_HOST: env.DATABASE_HOST ?? compose.host,
    DATABASE_PORT: env.DATABASE_PORT ?? compose.port,
    DATABASE_NAME: database ?? env.DATABASE_NAME ?? `${compose.database}${TEST_DATABASE_SUFFIX}`,
    DATABASE_USERNAME: env.DATABASE_USERNAME ?? compose.user,
  };

  /* THE FILE BRANCH IS THE DEFAULT BECAUSE IT IS THE BRANCH PRODUCTION TAKES.
     `compose.yaml` sets `POSTGRES_PASSWORD_FILE` rather than
     `POSTGRES_PASSWORD` for exactly this reason, and its comment says so: a
     path production takes that no developer ever exercises is a path that is
     broken until the day it matters. An explicitly exported
     `DATABASE_PASSWORD` still wins, since somebody who set it means it. */
  if (env.DATABASE_PASSWORD) resolved.DATABASE_PASSWORD = env.DATABASE_PASSWORD;
  else resolved.DATABASE_PASSWORD_FILE = env.DATABASE_PASSWORD_FILE ?? compose.passwordFile;

  return resolved;
}
