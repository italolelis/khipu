/**
 * Which database this process is using, and what version it is on.
 *
 * ALL THAT IS LEFT OF THE CLIENT MODULE, AND THE SUBTRACTION IS khipu-private#149. This file
 * used to open the SQLite connection at module evaluation and export it as `db`;
 * `Scope` carried that object and 275 synchronous call sites read it. The
 * connection now lives in `src/storage/sqlite/client.ts`, inside the adapter
 * that is the only thing entitled to it, and every one of those call sites goes
 * through the repository port.
 *
 * WHAT THAT BUYS IS A PROPERTY OF THE MODULE GRAPH RATHER THAN A CONVENTION.
 * ADR-0004: "`better-sqlite3` moves to `devDependencies`, and adapter selection
 * is a dynamic `import()`… excluding it from the production image is sufficient
 * to guarantee the SQLite adapter is unreachable there." That was not true while
 * this module held a static `import Database from "better-sqlite3"`, because
 * every route reaches this module for the version report — so the driver was in
 * the image whatever `DATABASE_ADAPTER` said. It is not any more, and
 * `adapter-boundaries.test.ts` walks the graph and says so.
 *
 * THE POSTGRES REFUSAL WENT WITH IT. Under `DATABASE_ADAPTER=postgres` this file
 * used to hand back a Proxy that threw on every property, because a `db` had to
 * EXIST for the call sites even where it could not answer. With no call sites
 * there is nothing to refuse, and a module that is simply not loaded is a better
 * boundary than an object that says no.
 *
 * Deliberately NOT marked `server-only`: this module and the libs above it are
 * shared with the CLI scripts in `scripts/`, which run under tsx rather than the
 * Next bundler and would throw on that import. Client components cannot reach
 * the adapter behind it anyway — it pulls in `node:fs` and a native module,
 * which fail to bundle for the browser — so the boundary is the module graph.
 */
import { resolveDatabaseConfig } from "./config";
import { currentVersion, sqliteDriver, type Version } from "./migrate";
import { postgresPool, postgresSchemaVersion } from "./pg";

// Which database, and where, is decided in one place — see `./config.ts` for
// why the two Postgres connection forms are never merged. Resolved once, here,
// so that a contradiction in the environment is reported as such rather than as
// a connection failure.
const config = resolveDatabaseConfig();

/** The adapter actually in use, for anything that has to branch on it. */
export const adapter = config.adapter;

/* The pool, built at module scope so that one exists per dev session rather
   than per request — and built HERE, after `db`, so that a Postgres that is
   down cannot stop the module from evaluating. Creating a pool opens no
   connection; see `./pg.ts`. */
if (config.adapter === "postgres") postgresPool(config);

/**
 * The applied schema version, as the running app sees it.
 *
 * ASKED OF THE DATABASE RATHER THAN OF THE FILES, and the difference is the
 * entire value of the answer. Reading the highest version in
 * `migrations/{dialect}/` reports what the image SHIPS, which is known at build
 * time and cannot be wrong; reading `schema_migrations` reports what somebody
 * actually applied, which is the number that differs when a deploy skipped the
 * migration job. khipu-private#150 compares the two in `src/lib/health.ts` and serves `/ready`
 * with a 503 naming both versions on a mismatch — not the refusal-to-start the
 * issue first specified, because a process that exits takes its diagnosis with it.
 */
export async function schemaVersion(): Promise<Version | undefined> {
  if (config.adapter === "postgres") return postgresSchemaVersion(config);

  /* THE IMPORT IS DYNAMIC, AND IT IS THE ONLY REASON THIS FUNCTION CAN STILL
     LIVE ABOVE BOTH ADAPTERS. A static edge from here to the SQLite client is a
     static edge from every route that reports the schema version to the SQLite
     native module — which is the whole thing khipu-private#149 removes. `src/storage/
     index.ts` makes the same move for the same reason and argues it at length;
     `adapter-boundaries.test.ts` refutes the static version of it.

     A LITERAL SPECIFIER, NOT A COMPUTED ONE: neither Turbopack nor webpack can
     follow a template literal to a module, so a computed specifier either fails
     to resolve at build time or resolves by glob — which would bundle the very
     thing the branch exists to exclude. */
  /* scope-audit: reaches the client directly because this function IS the
     version report, and a version is a property of the connection rather than
     of any user's data. There is no scope to take: the route that calls it
     answers before anybody has signed in, which `src/app/internal/db/route.ts`
     argues is why it is not behind auth. */
  const { db } = await import("@/storage/sqlite/client");
  return currentVersion(sqliteDriver(db.$client));
}
