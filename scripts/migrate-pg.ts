#!/usr/bin/env tsx
/**
 * Apply the Postgres migration chain to the Postgres the environment names.
 *
 *   npm run migrate:pg              # up to the top of the chain
 *   npm run migrate:pg -- --to 0    # all the way back down
 *   npm run migrate:pg -- --status  # read the version, change nothing
 *
 * WHY THIS EXISTS WHEN `golang-migrate` IS THE PRODUCTION APPLIER. ADR-0004
 * makes golang-migrate the only applier in production, run as a one-shot Swarm
 * job out of the orchestration repo. That is not a thing a developer can run
 * against the compose Postgres without a Go toolchain or another container, so
 * the local command is the TypeScript applier pointed at `pgDriver` — the same
 * `migrations/postgres/*.sql` files, in the same order, writing the same
 * `schema_migrations` table golang-migrate reads. The risk of two appliers
 * disagreeing is bounded by that table having one shape, which is why
 * `pgDriver.ensureTable` emits golang-migrate's own DDL verbatim.
 *
 * IT REFUSES TO GUESS AT THE CONNECTION. There is no fallback to the compose
 * defaults, because a script that invents a host connects to something when it
 * should have complained: the one failure `src/db/config.ts` exists to make
 * impossible is a connection nobody wrote down. `.env.example` has the block
 * to paste into `.env.local`.
 *
 * IT DOES NOT IMPORT `@/db`, which would open the SQLite database as a side
 * effect of module evaluation — `AGENTS.md` records a script that acquired
 * such an import while being tidied and wrote to the real financial database
 * twice before anyone noticed.
 */
import { config as dotenv } from "dotenv";
import { applyMigrations, currentVersion, migrationsIn, pgDriver } from "../src/db/migrate";
import { resolveDatabaseConfig } from "../src/db/config";
import { describePostgresTarget, endPostgresPool, withPostgresClient } from "../src/db/pg";

// .env.local, not .env — that is where .gitignore keeps machine configuration.
// Plain `dotenv/config` reads .env and would silently find nothing.
dotenv({ path: ".env.local", quiet: true });

const CHAIN = "migrations/postgres";

const args = process.argv.slice(2);
const status = args.includes("--status");
const toIndex = args.indexOf("--to");
const to = toIndex === -1 ? undefined : Number(args[toIndex + 1]);
if (toIndex !== -1 && !Number.isInteger(to)) {
  console.error(`--to needs a version number, got ${args[toIndex + 1]}`);
  process.exit(1);
}

const dbConfig = resolveDatabaseConfig();
if (dbConfig.adapter !== "postgres") {
  console.error(
    "migrate:pg needs DATABASE_ADAPTER=postgres. This command applies the Postgres\n"
    + "chain; the SQLite chain is applied by `npm run test:unit` (throwaway database)\n"
    + "and checked by `npm run migrations:check`.",
  );
  process.exit(1);
}

const target = describePostgresTarget(dbConfig.connection);
const migrations = migrationsIn(CHAIN);
console.log(`${CHAIN} → postgres at ${target}`);

try {
  await withPostgresClient(async (client) => {
    const driver = pgDriver(client);

    if (status) {
      const at = await currentVersion(driver);
      console.log(at
        ? `  at version ${at.version}${at.dirty ? " — DIRTY" : ""}`
        : "  nothing applied");
      return;
    }

    /* The direction is read BEFORE applying, because afterwards the version
       has already moved and there is nothing left to compare against. It is
       only used to decide which of the two filenames to print. */
    const before = await currentVersion(driver);
    const reversing = to !== undefined && to < (before?.version ?? 0);

    /* Each name as it is applied, because ADR-0004 asks for a failed deploy to
       be legible from `docker service logs` alone — and because "0 migrations
       applied" is the answer that tells an operator the job ran against a
       database that was already up to date rather than doing nothing. */
    const applied = await applyMigrations(driver, migrations, to === undefined ? {} : { to });
    for (const m of applied) console.log(`  applied ${reversing ? m.downName : m.name}`);

    const at = await currentVersion(driver);
    console.log(
      `${applied.length} migration${applied.length === 1 ? "" : "s"} applied — `
      + (at ? `now at version ${at.version}${at.dirty ? " (DIRTY)" : ""}` : "nothing applied"),
    );
  }, dbConfig);
} finally {
  /* Or the process hangs: the pool keeps its idle connections, and an idle
     connection is an open socket Node counts as work outstanding. */
  await endPostgresPool();
}
