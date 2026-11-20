#!/usr/bin/env tsx
/**
 * The suite, against Postgres.
 *
 *     npm run pg:up && npm run test:pg
 *
 * ONE SUITE, ONE VARIABLE. ADR-0004: "The suite's value is that flipping one
 * environment variable re-runs every existing assertion against a different
 * database." So this runs exactly the files `npm run test:unit` runs, with
 * `DATABASE_ADAPTER=postgres` in the environment and nothing else changed. No
 * second suite, no parallel copies of any test, no list of which tests are
 * "the Postgres ones".
 *
 * ---------------------------------------------------------------------------
 * EVERY FILE IS EXPECTED TO PASS NOW, WHICH IS WHAT khipu-private#149 CHANGED HERE.
 *
 * Until khipu-private#149 most of them could not. The database-touching tests drove
 * `scope.db` — 275 synchronous `.all()` / `.get()` / `.run()` call sites — and
 * `better-sqlite3` is synchronous while no Postgres driver for Node is, so
 * there was no `db` that could satisfy them: ADR-0004 specifies an async sweep
 * onto repositories precisely because a swap is impossible. `@/db` handed back
 * a `db` that refused, every un-migrated file failed on that one refusal, and
 * this command classified those failures rather than counting them: a file whose
 * EVERY failure was the refusal was reported as waiting for its batch, and
 * `./pg-pending.txt` ratcheted the set so that a file JOINING it failed the run.
 *
 * ALL OF THAT MACHINERY IS GONE, AND ITS ABSENCE IS THE SIMPLIFICATION khipu-private#149
 * PROMISED. There is no `scope.db`, so there is no refusal to recognise, no
 * pending bucket, no ratchet file and no `--write-pending`. A failure is a
 * failure — which is what this command always existed to tell you, and is now
 * all it can say.
 *
 * WHAT SURVIVED, AND WHY EACH PIECE EARNED IT.
 *
 * THE SQLITE-ONLY DECLARATION. `./pg-classify.ts` still owns it: a file whose
 * SUBJECT is something SQLite has and Postgres does not — the view-sync
 * workaround, the generated SQL fragment — produces a mismatch that is correct
 * behaviour, and reporting that as a cross-adapter disagreement is a false alarm
 * in the one command that exists to raise real ones. It is not an escape hatch:
 * the marker must carry a reason, and `pg-classify.test.ts` asserts the set is
 * small and that each member names coverage that exists and is run.
 *
 * THE OUTPUT LEADS WITH COVERAGE AND NOT WITH A VERDICT. "111 files
 * passed" is true and misleading: most of those never opened a connection,
 * because most of this suite is pure logic. So every run prints the four
 * buckets over the number of files that CAN reach a database — "75 of 78 ran
 * green on Postgres, 3 declared sqlite-only" — and those have to sum to the
 * denominator, which is asserted. A bare PASS can be misread as coverage; that
 * line cannot. `TOUCHES_DATABASE` below carries the argument for how the
 * denominator is found, and for why the obvious way of measuring it was wrong
 * rather than merely imprecise.
 *
 * ---------------------------------------------------------------------------
 * WHY ONE FILE PER PROCESS, WHICH COSTS ABOUT A MINUTE.
 *
 * The first version ran all 162 files in one `tsx --test` and re-ran only the
 * failures to classify them. Faster, and it cannot answer the coverage point
 * above: in a combined run node:test nests every file's output, so attributing
 * an error means parsing TAP indentation, and there is no per-file boundary at
 * which to read the server's counters. Per-file gives exact attribution and an
 * honest coverage number — and this is a
 * command run by hand a few times a batch, not the loop that runs hundreds of
 * times a day. That loop is `npm run test:unit` and nothing here touches it.
 *
 * ---------------------------------------------------------------------------
 * WHY IT IS NOT IN CI, WHICH IS THE QUESTION A FUTURE READER WILL HAVE.
 *
 * ADR-0004 is explicit and it is not an oversight: "CI never tests Postgres,
 * deliberately… the rejected alternative was a container in the test loop, and
 * it was judged too much machinery for too little return at one user." The
 * substitutes are `npm run schema:parity`, `npm run migrations:check` and this
 * command run by hand.
 */
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { describeDatabaseConfig, resolveDatabaseConfig } from "../src/db/config";
import { composeDatabase, composeEnvironment } from "./compose-postgres";
import { declaredSqliteOnly } from "./pg-classify";

/* ---------------------------------------------------------------------------
   The connection, defaulted from `compose.yaml` and overridable.

   `./compose-postgres.ts` carries the argument for reading the compose file
   rather than restating its values, and for defaulting at all — the short
   version is that a test command needing five environment variables before it
   says anything is a command nobody runs, while an application that invents a
   host is the failure `src/db/config.ts` exists to prevent.

   ASSIGNED INTO `process.env` BEFORE THE RESOLVER IS CALLED, and before
   anything is spawned, so that the child processes inherit exactly the
   connection this script reported. Building the environment and passing it only
   to the children would leave this script resolving one configuration and the
   tests using another, and the line it prints would be about the wrong
   database.
--------------------------------------------------------------------------- */
Object.assign(process.env, composeEnvironment());

/** Exactly the globs `npm run test:unit` uses, plus the live chain tests. */
const GLOBS = [
  "src/**/__tests__/*.test.ts",
  "src/**/__tests__/*.test.tsx",
  /* `__live__` IS IN AND IS NOT A SECOND SUITE. It holds the tests that apply
     the Postgres chain to a scratch database and reverse it — the ones that
     cannot run without a server at all. They own their own database and drop it
     afterwards, deliberately, since their subject is a chain that drops all 42
     tables. */
  "src/**/__live__/*.test.ts",
];

/** The flags `test:unit` runs with, so the two commands differ in the store only. */
const TEST_FLAGS = ["--test", "--experimental-test-module-mocks"];

/** The files expected to be waiting for their batch. See point TWO above. */

const config = resolveDatabaseConfig();

if (config.adapter !== "postgres") {
  console.error(
    "npm run test:pg sets DATABASE_ADAPTER=postgres, and the resolver says "
    + `${describeDatabaseConfig(config)}. Something in the environment is overriding it — `
    + "most likely a DATABASE_ADAPTER exported in this shell.",
  );
  process.exit(1);
}

const TARGET = process.env.DATABASE_NAME;

/* ---------------------------------------------------------------------------
   A connection to the MAINTENANCE database, used once and never for a test.

   It exists to create the target database on first run. `CREATE DATABASE`
   cannot run inside a transaction and cannot run from a connection to the
   database being created, so it needs a connection to some other one — and the
   only database this repository knows exists is the one `compose.yaml`
   initialises the server with.

   IT IS CLOSED BEFORE THE FIRST TEST RUNS. An idle connection held for the
   length of the suite is one of Postgres's ten, and it would be holding it
   against the maintenance database for no reason at all once the target
   exists.
--------------------------------------------------------------------------- */
/** Read the same way `src/db/pg.ts` reads it: a file wins when both are set. */
function databasePassword(): string | undefined {
  return process.env.DATABASE_PASSWORD_FILE
    ? readFileSync(process.env.DATABASE_PASSWORD_FILE, "utf8").replace(/\r?\n$/, "").trim()
    : process.env.DATABASE_PASSWORD;
}

/** A plain connection to `database`, sharing every other setting with the rest of this script. */
function clientFor(database: string): Client {
  return new Client({
    host: process.env.DATABASE_HOST,
    port: Number(process.env.DATABASE_PORT),
    database,
    user: process.env.DATABASE_USERNAME,
    password: databasePassword(),
    connectionTimeoutMillis: 5000,
  });
}

function maintenanceClient(): Client {
  return clientFor(composeDatabase());
}

/* ---------------------------------------------------------------------------
   WHICH FILES TOUCH A DATABASE AT ALL, WHICH IS THE DENOMINATOR THE COVERAGE
   NUMBER NEEDS.

   "111 files passed" is true of a run in which five files opened a connection:
   most of this suite is pure logic and passes on any adapter, so a pass count
   says almost nothing about whether Postgres was exercised. The number worth
   printing is five out of the FIFTY-EIGHT that could have.

   THE FIRST VERSION MEASURED IT FROM THE SERVER AND WAS WRONG, not merely
   imprecise, and printing the file names is what exposed it. It read
   `pg_stat_database.xact_commit + xact_rollback` for the target database before
   and after each file and counted a file as having reached Postgres if the
   counter moved. Two identical runs reported 9 and 5 — and the 9 included
   `components/__tests__/rules-table.test.tsx` and
   `views/__tests__/accounts.test.tsx`, which open no connection at all. Those
   counters are per DATABASE, not per client: AUTOVACUUM on a database that was
   just rebuilt commits transactions of its own, asynchronously, and they land
   on whichever file happened to be running. A measurement that names a
   component test as a database test is not a measurement.

   SO IT IS ANSWERED FROM THE SOURCE, DETERMINISTICALLY. A test file reaches a
   database exactly when it builds a scope or imports the client or the port —
   there is no other way in, which is the whole point of `scope-audit.test.ts`.
   That is a static question with a stable answer and no server involved.

   AND THE ARITHMETIC CLOSES, WHICH IS THE CHECK ON IT. Every database-touching
   file must end up in exactly one of four buckets — passed, waiting, declared
   sqlite-only, failed — so the four have to sum to the denominator. They are
   compared below, and a mismatch prints rather than being smoothed over: it
   would mean the pattern here is missing a way to reach a database, which is
   the same gap `scope-audit.test.ts` exists to close and would make the
   coverage number an over-estimate.

   THE REJECTED ALTERNATIVE WAS INSTRUMENTING `src/db/pg.ts` to have each child
   report its own connections. That is the only way to measure what ACTUALLY
   happened rather than what could, it would be exact, and it puts a
   harness-only hook in the module that owns the production connection pool —
   so a measurement bug and a production bug would live in the same place.
--------------------------------------------------------------------------- */

/**
 * Every way a test file can reach a database.
 *
 * `scopeFor` and `systemScopeFor` are the only constructors of a `Scope`,
 * `globalScope` is the only one for a `GlobalScope`, and `@/db` and `@/storage`
 * are the two modules that hold a connection — `scope-audit.test.ts` is what
 * keeps that list complete, by failing any module outside the seam that reaches
 * past it. A file matching none of these cannot issue a query.
 */
const TOUCHES_DATABASE =
  /\bscopeFor\s*\(|\bsystemScopeFor\s*\(|\bglobalScope\s*\(|(?<!type\s)from "@\/(?:db|storage)/;

/**
 * Whether a test file could issue a query, as far as its source can say.
 *
 * COMMENTS ARE BLANKED FIRST, for the reason `scope-audit.test.ts` blanks them:
 * this codebase writes its reasons in prose and the prose names the modules it
 * argues about, so the paragraph above explaining what `scopeFor` is would
 * itself match. Newlines are preserved so nothing else shifts.
 *
 * AND A TYPE-ONLY IMPORT DOES NOT COUNT, which is why the pattern above has a
 * lookbehind. `row-shapes.test.ts` imports both schema declarations with
 * `import type` to compare them against the port at compile time; the import is
 * erased before anything runs and that file opens nothing.
 *
 * IT REMAINS AN UPPER BOUND AND THE OUTPUT SAYS SO. `scope-audit.test.ts` holds
 * `@/db` inside a REGEX — it is the module that polices who may import the
 * client — so it matches here and issues no query. Tightening further means
 * parsing TypeScript to tell a string literal from an import, which is a
 * compiler for a number that only has to be honest about its own direction: it
 * can over-count what was exercised and never under-count it, and the files are
 * named so a reader can see which ones genuinely did.
 */
function couldReachDatabase(source: string): boolean {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  return TOUCHES_DATABASE.test(code);
}

/* ---------------------------------------------------------------------------
   The target database, created if it is not there.

   THE DEFAULT TARGET IS `khipu_test` AND NOT `khipu`, which
   `./compose-postgres.ts` argues at length: the store is rebuilt by dropping
   the `public` schema, so a default of the database `compose.yaml` initialises
   would make this command — typed once, with nothing exported — destroy a
   morning's development. Which leaves that database not existing on a fresh
   clone, and `pg` reporting it as `3D000 database "khipu_test" does not exist`
   — an error about a database rather than about a missing setup step.

   SO IT IS CREATED ONCE, HERE, AND REBUILT PER RUN BY `test-db.ts`. That split
   is deliberate. `CREATE DATABASE` cannot run inside a transaction and cannot
   run from a connection to the database being created, so it needs a second
   connection to a maintenance database — which is exactly the cost that got
   database-per-run rejected as the per-run isolation mechanism. Paying it once,
   on first use, is a different trade: `test-db.ts` still needs nothing but the
   connection it was given.
--------------------------------------------------------------------------- */
async function ensureDatabase(probe: Client): Promise<void> {
  const maintenance = composeDatabase();
  if (TARGET === maintenance) {
    /* NOT REFUSED, ONLY NOTED. `src/db/pg.ts` makes the case against guessing
       which database is precious: every available definition of "production" is
       wrong in one direction or the other. Somebody who typed the name meant
       it, and `KHIPU_TEST_POSTGRES` is the opt-in that says so — but they
       should see it on the way past, because what happens next is
       `DROP SCHEMA public CASCADE`. */
    console.log(
      `# WARNING: the target is ${TARGET}, the database compose.yaml initialises the server\n`
      + "#   with — the one ADR-0004 says to develop against. Its public schema is about to\n"
      + "#   be dropped. Set DATABASE_NAME to something else if that was not meant.",
    );
    return;
  }

  const { rows } = await probe.query("SELECT 1 FROM pg_database WHERE datname = $1", [TARGET]);
  if (rows.length > 0) return;

  /* THE NAME IS INTERPOLATED BECAUSE `CREATE DATABASE` TAKES NO BOUND
     PARAMETER, and it is the one statement in this repository where that is
     true. It comes from `DATABASE_NAME`, so it is checked against what a
     Postgres identifier can be rather than trusted. */
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(TARGET ?? "")) {
    console.error(
      `DATABASE_NAME=${TARGET} is not a plain lower-case Postgres identifier, and this `
      + "script has to interpolate it: CREATE DATABASE takes no bound parameter. Create "
      + "the database by hand, or use a simpler name.",
    );
    process.exit(1);
  }

  console.log(`# creating ${TARGET}, which did not exist`);
  await probe.query(`CREATE DATABASE ${TARGET}`);
}

/* ---------------------------------------------------------------------------
   ONE RUN AT A TIME AGAINST ONE TARGET, PROVEN RATHER THAN HOPED FOR (khipu-private#178).

   khipu-private#178 was reported as a one-in-five flake: files failing in ways that only
   made sense if they had run against a DIFFERENT run's data — `date-format
   .test.ts` reading a preference a previous run had saved, `pg-core/session
   .ts` erroring mid-query. The candidate everyone reached for first was the
   rebuild racing its own test files, but it cannot: `test-db.ts` is `spawnSync`
   below, which blocks this process until that child exits, and its own
   `postgresStore()` is `await`ed to completion before it exits. One invocation
   of this script cannot outrun its own rebuild.

   TWO CAN OUTRUN EACH OTHER, though, and reproducing that is what actually
   explained khipu-private#178: two `npm run test:pg` processes started a few hundred
   milliseconds apart against the SAME target reliably produced both reported
   symptoms — one run's `DROP SCHEMA public CASCADE` firing while the other's
   files were mid-suite, and `schema_migrations` bookkeeping racing itself
   across two connections. Nothing here ever stopped that: two developers
   running the default target, or the same developer re-running after a
   forgotten background job, share `khipu_test` with no coordination at all.

   SO THIS PROCESS TAKES AN EXCLUSIVE, SESSION-LEVEL ADVISORY LOCK ON THE
   TARGET DATABASE BEFORE TOUCHING IT, and a second invocation that cannot get
   it refuses to start rather than interleave with the first. Advisory locks
   are the right tool and not a heavier one borrowed for convenience: they are
   scoped to the database the holding connection is on, so two runs against
   TWO DIFFERENT targets — my `khipu_test_178` and somebody else's `khipu_test`
   — never contend, which is exactly the isolation `DATABASE_NAME` already
   promises. A `pg_advisory_lock` table row or a lock file would need its own
   cleanup path for a crashed run; this needs none, because Postgres releases
   a session-level advisory lock the moment the session's connection closes —
   including an ungraceful one, which is every exit this script makes below.

   IT IS `.end()`ED EXPLICITLY ONLY ON THE CLEAN PATH, at the very bottom of
   this file. Every OTHER exit here already calls `process.exit`, which tears
   the socket down without running another line of JavaScript — and Postgres
   releases a session-level advisory lock on any disconnection, graceful or
   not, so those paths need no matching call. The one exit that does not go
   through `process.exit` is a clean run falling off the end of the file, and
   without an explicit `.end()` there this held-open connection is a
   referenced handle that would keep the process alive forever. */
const REBUILD_LOCK = 178_178; // arbitrary; only has to be the same constant on both sides of a race

async function claimTarget(target: string): Promise<Client> {
  const lock = clientFor(target);
  await lock.connect();
  const { rows: [row] } = await lock.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock($1) AS locked", [REBUILD_LOCK],
  );
  if (!row?.locked) {
    console.error(
      `refusing to start: another npm run test:pg already holds ${target} — it is either\n`
      + "rebuilding the store or mid-suite, and interleaving with it is khipu-private#178. Wait for that\n"
      + "run to finish, or point this one at a different database with DATABASE_NAME (and\n"
      + "KHIPU_TEST_POSTGRES set to match, per src/db/pg.ts's opt-in rule).",
    );
    await lock.end();
    process.exit(1);
  }
  return lock;
}

/* -- Set up ---------------------------------------------------------------- */

const probe = maintenanceClient();
try {
  await probe.connect();
} catch (err) {
  console.error(
    `no Postgres answering at ${process.env.DATABASE_HOST}:${process.env.DATABASE_PORT}`
    + `/${composeDatabase()}: ${(err as Error).message}\nRun \`npm run pg:up\`.`,
  );
  process.exit(1);
}

await ensureDatabase(probe);
/* Closed before anything runs. It was only ever needed to create the target
   database, and an idle connection held for the length of the suite is one of
   Postgres's ten held for nothing. */
await probe.end();

/* TARGET is a validated identifier by this point: ensureDatabase above either
   found it already existing or created it, and both paths already refuse an
   invalid or empty name. See the block comment on claimTarget for why this
   connection stays open, unreleased, for the rest of the script. */
const lock = await claimTarget(TARGET!);

/* The store, rebuilt by the same script the SQLite suite uses, so that a broken
   migration fails both suites on their first command rather than one of them
   somewhere in the middle. That script holds the argument for what isolation
   means on each side, and refuses to touch a Postgres without the opt-in.

   SPAWNED RATHER THAN IMPORTED: it is a script with a top-level `await` and a
   `process.exit` in it, and importing one into another makes its failure path
   this script's failure path. */
console.log(`# rebuilding the test store — ${describeDatabaseConfig(config)}`);

const store = spawnSync("npx", ["tsx", "scripts/test-db.ts"], { stdio: "inherit" });
if (store.status !== 0) {
  console.error("the Postgres test store could not be built, so nothing below would mean anything.");
  process.exit(store.status ?? 1);
}

const files = GLOBS.flatMap((glob) => globSync(glob)).sort();
if (files.length === 0) {
  console.error("no test files matched — run this from the repository root.");
  process.exit(1);
}

/* -- Run, one file per process --------------------------------------------- */

console.log(`# ${files.length} test files, against ${describeDatabaseConfig(config)}\n`);

const passed: string[] = [];
/** Files that declared themselves about SQLite, with the reason each gave. */
const sqliteOnly: Array<{ file: string; reason: string }> = [];
const broken: Array<{ file: string; why: string[] }> = [];
/** Files that can reach a database at all. The coverage denominator. */
const touchesDatabase = new Set<string>();

for (const file of files) {
  /* THE DECLARATION IS READ BEFORE THE FILE IS RUN, not used to excuse its
     failure afterwards. `./pg-classify.ts` carries the argument: a file that is
     ABOUT one adapter — `schema-version.test.ts` asserts `adapter: "sqlite"`
     and reads `migrations/sqlite` on purpose — produces a mismatch that is
     correct behaviour, and reporting that as a cross-adapter disagreement is a
     false alarm in the one command that exists to raise real ones. It is not an
     escape hatch for a failing test: the marker must carry a reason, and
     `pg-classify.test.ts` asserts the set is small and that each member names
     where its Postgres half is covered.

     `__live__` FILES ARE NEVER DECLARED, because they need a server by
     definition and are not run on SQLite at all. */
  const source = readFileSync(file, "utf8");
  if (couldReachDatabase(source)) touchesDatabase.add(file);

  const reason = declaredSqliteOnly(source);
  if (reason !== undefined) {
    sqliteOnly.push({ file, reason });
    process.stdout.write(`  ~ ${file}  — declared sqlite-only\n`);
    continue;
  }

  const run = spawnSync(
    "npx",
    ["tsx", ...TEST_FLAGS, "--test-reporter=tap", file],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const tap = `${run.stdout ?? ""}${run.stderr ?? ""}`;

  if (run.status === 0) {
    passed.push(file);
    process.stdout.write(`  ✓ ${file}\n`);
    continue;
  }

  /* THE WHOLE TAP IS THE FINDING NOW. Until khipu-private#149 this went through
     `classifyTap`, which decided whether every failure in the file was the
     missing-query-builder refusal and therefore expected. There is no such
     refusal any more, so there is nothing to classify: a non-zero exit is a
     disagreement between the adapters or a test that does not hold on Postgres,
     and both want the output in front of a person. */
  broken.push({ file, why: failureLines(tap) });
  process.stdout.write(`  ✖ ${file}\n`);
  for (const why of failureLines(tap)) process.stdout.write(`      ${why}\n`);
}

/**
 * The `not ok` lines of a TAP run, which is what a reader wants first.
 *
 * DELIBERATELY NOT A PARSER. `./pg-classify.ts` needed one because it had to
 * decide whether a failure was the EXPECTED one, and getting that wrong in the
 * lenient direction would have hidden the only thing this command exists to
 * find. Nothing is expected now, so this only has to point at the file and let
 * the reader run it — and a summariser that drops a line is worse than one that
 * prints a few too many.
 */
function failureLines(tap: string): string[] {
  const lines = tap.split("\n")
    .filter((line) => /^\s*not ok \d+ - /.test(line))
    .map((line) => line.trim());
  return lines.length ? lines : ["no `not ok` line — run this file directly to see why"];
}

/* -- What happened --------------------------------------------------------- */

const line = "─".repeat(74);
console.log(`\n${line}`);
console.log(`Postgres: ${describeDatabaseConfig(config)}`);
console.log("");

/* COVERAGE FIRST, BECAUSE IT IS THE NUMBER THAT CAN BE MISREAD. "154 files
   passed" is true of a run in which twelve files touched the database — most of
   this suite is pure logic and passes on any adapter, so a pass count says
   almost nothing about whether Postgres was exercised. */
const touching = touchesDatabase.size;
const greenOnPostgres = passed.filter((file) => touchesDatabase.has(file));

console.log(
  `  ${touching} of ${files.length} files COULD reach a database. The other `
  + `${files.length - touching} are pure logic\n    and pass on any adapter, so a pass `
  + "count is not a coverage number.\n",
);
console.log(`  Of those ${touching}:`);
console.log(
  `    ${greenOnPostgres.length} PASSED ON POSTGRES — an upper bound on what was actually`
  + "\n        exercised, since this is read from the source; the names are so it\n"
  + "        can be checked:",
);
/* NAMED AND NOT JUST COUNTED, because the count is the whole claim — and
   because printing the names is what exposed the PREVIOUS measurement as wrong
   rather than merely unstable: it listed two component tests among the files it
   said had reached the database. */
for (const file of greenOnPostgres.sort()) console.log(`          ${file}`);
console.log(`    ${sqliteOnly.length} declared themselves sqlite-only and were not run`);
console.log(`    ${broken.length} failed for another reason`);

/* THE ARITHMETIC HAS TO CLOSE, or the denominator is wrong. Every
   database-touching file lands in exactly one bucket, so a mismatch means
   `TOUCHES_DATABASE` missed a way to reach a database — which would make the
   coverage number an OVER-estimate of how much was proved, which is the only
   direction that matters. Reported rather than thrown: it is a defect in the
   measurement, and the test results above are still true. */
const accounted = greenOnPostgres.length + sqliteOnly.length + broken.length;
if (accounted !== touching) {
  console.log(
    `\n  ! the buckets sum to ${accounted} and ${touching} files touch a database, so the\n`
    + "    coverage denominator is wrong — couldReachDatabase in scripts/test-pg.ts is\n"
    + "    missing a way to reach one, and the number above is an over-estimate.",
  );
}

if (sqliteOnly.length > 0) {
  /* PRINTED EVERY RUN, WITH THE REASONS. Each one is a hole in the parity suite
     — a file this command does not check on Postgres at all — so the set is not
     something to accept silently. `pg-classify.test.ts` pins it; this is what
     makes it visible to whoever is looking at the output rather than only to
     whoever runs the unit suite. */
  console.log("\n  Not run, by their own declaration:");
  for (const { file, reason } of sqliteOnly) {
    console.log(`    ~ ${file}`);
    console.log(`        ${reason}`);
  }
}

let failing = broken.length > 0;

if (broken.length > 0) {
  console.log("\n✖ Failed on Postgres:");
  for (const { file, why } of broken) {
    console.log(`    ${file}`);
    for (const reason of why) console.log(`      ${reason}`);
  }
  console.log(
    "\n  Each of these is a real disagreement between the adapters, or a test that\n"
    + "  does not hold on Postgres. Since khipu-private#149 there is no other kind of failure\n"
    + "  here — no file is waiting for a batch — which is the only thing this\n"
    + "  command has ever existed to tell you.\n"
    + "\n  Re-run one on its own to see it:\n"
    + "    DATABASE_ADAPTER=postgres KHIPU_TEST_POSTGRES=1 npx tsx --test <file>",
  );
}

if (failing) process.exit(1);

/* Releases the target's advisory lock — see the block comment on claimTarget.
   Every exit above this line went through `process.exit` instead and needed
   no matching call. */
await lock.end();

console.log(
  `\n✓ ${greenOnPostgres.length} of the ${touching} database-touching files passed on Postgres, and`
  + "\n  nothing disagrees across the adapters.",
);
