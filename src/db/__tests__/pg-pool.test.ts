import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { inspect } from "node:util";
import { join } from "node:path";
import {
  DatabaseConnectionError,
  describePostgresTarget,
  endPostgresPool,
  postgresPool,
  withPostgresClient,
} from "@/db/pg";
import type { DatabaseConfig, Secret } from "@/db/config";

/* ---------------------------------------------------------------------------
   The pool's lifecycle and its error messages, with no Postgres anywhere.

   NONE OF THIS NEEDS A SERVER, which is the point. `new Pool()` opens no
   connection — `pg` connects on the first checkout — so the singleton, the
   pool options and the target description are all observable on a laptop with
   Docker switched off. The one test that does attempt a connection aims at a
   port nothing listens on, because "refused" IS the case being asserted.

   THE TWO FAILURES BEING WRITTEN AGAINST:

   ONE, A POOL PER SAVE. Next's dev server re-evaluates a module every time a
   file it depends on changes. A module-level `new Pool()` therefore builds a
   fresh pool on each save, each holding its own idle connections, with no
   reference left to `end()` the previous one. The session works for twenty
   minutes and then every page answers "too many clients already" — which
   reads as a Postgres misconfiguration and is not one.

   TWO, A PASSWORD IN A LOG. Nobody decides to log a password; they log the
   error, and `pg` puts connection details in its errors. An operator debugging
   a refused connection needs the host and the database — that is the whole
   question, "wrong Postgres or stale password" — and needs the password to be
   absent from every rendering of the failure, including the stack and
   `util.inspect`.
--------------------------------------------------------------------------- */

/** A password that redacts through every printing path. See `@/db/config`. */
const secret = (value: string): Secret => ({
  reveal: () => value,
  toString: () => "[redacted]",
  toJSON: () => "[redacted]",
  [inspect.custom]: () => "[redacted]",
});

const PASSWORD = "correct-horse-battery-staple";

const parts = (overrides: Partial<{ host: string; port: number }> = {}): DatabaseConfig => ({
  adapter: "postgres",
  connection: {
    kind: "parts",
    host: overrides.host ?? "127.0.0.1",
    port: overrides.port ?? 5432,
    database: "khipu",
    user: "khipu",
    password: secret(PASSWORD),
  },
});

/* A pool parked on `globalThis` outlives a module, which is the feature — and
   it also outlives a test, which is not. Every test below ends it.

   `KHIPU_TEST_POSTGRES` is cleared too: these tests run under
   `NODE_TEST_CONTEXT`, the guard in `@/db/pg` refuses a test run that did not
   opt in, and a test that sets the variable must not leave it set for the
   next one — which would turn the refusal assertion below into a connection
   attempt without anybody noticing. */
test.afterEach(async () => {
  delete process.env.KHIPU_TEST_POSTGRES;
  await endPostgresPool();
});

/* ── The cross-reload singleton ───────────────────────────────────────────── */

test("THE POOL SURVIVES A MODULE RE-EVALUATION, or the dev server leaks one pool per save", async () => {
  const first = postgresPool(parts());

  /* A fresh evaluation of the same module, which is what Next's dev server
     does on save: a new module record, new module-level state, the same
     `globalThis`. A query string is the only way to ask Node's loader for
     that, and it is exactly the thing the `__khipuPgPool` global exists to
     survive. */
  const reloaded = await import(`../pg.ts?save=${Date.now()}`) as typeof import("../pg");

  assert.notEqual(reloaded.postgresPool, postgresPool, "the module was not re-evaluated");
  assert.equal(reloaded.postgresPool(parts()), first,
    "a re-evaluated module built a second pool; the connections of the first are now unreachable");
});

test("and asking twice in one evaluation is the same pool", () => {
  assert.equal(postgresPool(parts()), postgresPool(parts()));
});

test("AND IN PRODUCTION TOO, which is the configuration that was not cached", async () => {
  /* THE TWO TESTS ABOVE PASSED WHILE PRODUCTION LEAKED A POOL PER QUERY, and
     that is the whole reason this one exists. The park was
     `if (process.env.NODE_ENV !== "production") g.__khipuPgPool = pool`, and
     the unit suite never runs as production — so every singleton assertion in
     this file was made against the one configuration where the singleton was
     switched on, and the deployed one was unasserted.

     WHAT IT COST, MEASURED IN THE IMAGE. `withPostgresClient` calls
     `postgresPool` on every checkout, so with nothing cached each query built
     a new pool of up to ten. ONE request to `/` opened 61 connections to the
     compose Postgres; the second page load exhausted `max_connections` and the
     app answered every route with "sorry, too many clients already" — which,
     as this file's own header says, looks like a Postgres misconfiguration and
     is not. ADR-0004 asks for one pool of ten and calls that "generous at one
     user".

     THE REJECTED REASON IS WORTH KEEPING because it is nearly right. The old
     comment said parking in production "would only be a way for two
     independently-configured pools to silently become one", reasoning that
     production evaluates a module once so no cache is needed. Both halves are
     wrong: a bundled build duplicates this module into route chunks, and more
     simply the global is not a cross-reload trick here — it is the ONLY store
     the function has, so switching it off does not disable an optimisation, it
     disables the singleton. The two-pools risk is real and is handled by the
     adapter refusal above plus `endPostgresPool`, which every test here calls. */
  /* CAST BECAUSE `NODE_ENV` IS TYPED READ-ONLY, and this is the one legitimate
     place to write it. AGENTS.md's "never set NODE_ENV manually" is about
     shells and build scripts, where a stale `development` breaks `next build`;
     here the whole subject IS the production branch, and restoring it in a
     `finally` keeps the rest of the file honest. */
  const env = process.env as Record<string, string | undefined>;
  const before = env.NODE_ENV;
  try {
    /* Assigned rather than spawned: `postgresPool` reads this on the call, so
       flipping it is enough to exercise the production branch. */
    env.NODE_ENV = "production";
    await endPostgresPool();

    const first = postgresPool(parts());
    assert.equal(
      postgresPool(parts()), first,
      "production built a second pool for the same configuration — every query now "
      + "holds its own ten connections and the image exhausts max_connections on the "
      + "second page load",
    );

    /* And across a re-evaluation, which is what a route chunk's own copy of
       this module is in a standalone build. */
    const reloaded = await import(`../pg.ts?prod=${Date.now()}`) as typeof import("../pg");
    assert.equal(
      reloaded.postgresPool(parts()), first,
      "a second copy of this module built its own pool in production",
    );
  } finally {
    if (before === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = before;
  }
});

test("CREATING THE POOL OPENS NO CONNECTION, so module scope cannot fail on a Postgres that is down", () => {
  /* This is what makes it safe for `src/db/index.ts` to build the pool at
     module scope. If `new Pool()` connected, a production Postgres being
     restarted would stop the app from evaluating its own database module. */
  const pool = postgresPool(parts({ host: "192.0.2.1" }));

  assert.equal(pool.totalCount, 0);
  assert.equal(pool.idleCount, 0);
});

test("the pool is capped at 10, which ADR-0004 calls generous at one user", () => {
  assert.equal(postgresPool(parts()).options.max, 10);
});

test("AND NONE OF THE THREE SQLITE PRAGMAS BECAME A TIMEOUT, which would invert what one of them did", () => {
  /* `busy_timeout = 5000` exists because a second SQLite writer is refused
     INSTANTLY, so an import during a dev-server write lost the run. Postgres
     QUEUES a second writer, so the failure it defends against cannot happen —
     and `lock_timeout` would turn that successful wait into an error.
     `statement_timeout` is absent for a different reason: `npm run backfill`
     legitimately runs for minutes. */
  const options = postgresPool(parts()).options as unknown as Record<string, unknown>;

  assert.equal(options.lock_timeout, undefined);
  assert.equal(options.statement_timeout, undefined);
  assert.equal(options.query_timeout, undefined);
  // What IS set, because a host that does not answer is the real failure here.
  assert.equal(options.connectionTimeoutMillis, 10_000);
});

test("asking for a Postgres pool under the SQLite adapter is refused rather than half-honoured", () => {
  assert.throws(
    () => postgresPool({ adapter: "sqlite", path: ".tmp/test.db" }),
    (err: Error) => {
      assert.ok(err instanceof DatabaseConnectionError);
      assert.match(err.message, /DATABASE_ADAPTER=postgres/);
      return true;
    },
  );
});

test("AND THE REFUSAL SURVIVES A POOL ALREADY EXISTING, which the cache used to answer first", () => {
  /* The two lines were the wrong way round: the parked pool was returned
     before the adapter was checked, so once any pool existed a
     sqlite-configured caller got a live Postgres pool instead of the refusal.
     Reachable in a dev session that changes `DATABASE_ADAPTER` across a
     reload, and in any test that flips configuration — which is to say, in
     exactly the situation the refusal exists for. */
  postgresPool(parts());

  assert.throws(
    () => postgresPool({ adapter: "sqlite", path: ".tmp/test.db" }),
    /DATABASE_ADAPTER=postgres/,
    "a cached Postgres pool was handed to a caller configured for SQLite",
  );
});

/* ── Naming the target ────────────────────────────────────────────────────── */

test("the target names host, port, database and user", () => {
  assert.equal(
    describePostgresTarget({
      kind: "parts", host: "db.internal", port: 6543, database: "khipu", user: "khipu",
      password: secret(PASSWORD),
    }),
    "db.internal:6543/khipu as khipu",
  );
});

test("A DSN'S HOST AND DATABASE COME FROM THE DRIVER, not from a second connection-string parser", () => {
  /* `describeDatabaseConfig` deliberately refuses to describe a DSN, because a
     DSN embeds its password and printing the string writes a credential into
     every log. But an operator debugging one still needs the host. Writing a
     parser here would mean agreeing with `pg` about sslmode, unix sockets,
     multiple hosts and percent-encoding — and the first disagreement is an
     error naming the wrong database. So `pg` is asked what it parsed.

     `sslmode=disable` rather than `require` only because `pg` prints a
     deprecation warning for the latter, and a unit suite that writes to stderr
     trains its reader to ignore stderr. */
  const described = describePostgresTarget({
    kind: "dsn",
    dsn: `postgres://khipu:${PASSWORD}@db.internal:6543/khipu?sslmode=disable`,
  });

  assert.equal(described, "db.internal:6543/khipu as khipu");
  assert.ok(!described.includes(PASSWORD), "the DSN's password reached the description");
});

/* ── The failure an operator actually sees ────────────────────────────────── */

test("A TEST RUN IS REFUSED BEFORE IT CONNECTS, unless something said this Postgres was safe", async () => {
  /* `./index.ts` has refused to open the real SQLITE database from a test run
     since fixture rows landed in a real financial history. Postgres had no
     such guard, and the path to a WRITE was short: `@/db` → `schemaVersion()`
     → `currentVersion` → `pgDriver.ensureTable`, which is
     `CREATE TABLE IF NOT EXISTS "schema_migrations"` against whatever server
     the shell was pointing at. It needs the four variables exported, which is
     the state of a shell belonging to somebody developing against a remote
     Postgres.

     THE GUARD IS SHAPED THE OTHER WAY ROUND from the SQLite one, because
     Postgres has no default path to recognise — the resolver refuses to invent
     a host. So a test run reaches a server only when it opted in, and the
     opt-in is a variable rather than a heuristic for the same reason
     `KHIPU_DB` is: every available definition of "looks like production" is a
     guess that is wrong in one direction or the other.

     AND IT FIRES BEFORE THE CONNECT, which is the whole point — the port here
     is one nothing listens on, so if this ever regresses the assertion below
     still cannot reach a real server. */
  const before = process.env.KHIPU_TEST_POSTGRES;
  delete process.env.KHIPU_TEST_POSTGRES;
  try {
    const err = await withPostgresClient(async () => "connected", parts({ port: 1 }))
      .then(() => assert.fail("a test run connected to Postgres with no opt-in"))
      .catch((e: unknown) => e as Error);

    assert.ok(err instanceof DatabaseConnectionError, `not a DatabaseConnectionError: ${err}`);
    assert.match(err.message, /Refusing to connect to Postgres from a test run/);
    assert.match(err.message, /KHIPU_TEST_POSTGRES/, "the refusal does not say how to proceed");
    assert.match(err.message, /test:pg/, "the refusal does not name the command that sets it");
    // The connection was never attempted, so nothing `pg` says is in here.
    assert.ok(!/ECONNREFUSED/.test(err.message), "the refusal fired after the connect attempt");
  } finally {
    if (before === undefined) delete process.env.KHIPU_TEST_POSTGRES;
    else process.env.KHIPU_TEST_POSTGRES = before;
  }
});

test("AN UNREACHABLE POSTGRES NAMES THE HOST AND THE DATABASE, and never the password", async () => {
  /* `pg` gives one or the other and never both: a refused socket says
     `connect ECONNREFUSED 127.0.0.1:5432` with no database in it, and a
     refused password says `password authentication failed for user "khipu"`
     with no host in it. Neither distinguishes "pointed at the wrong Postgres"
     from "the password is stale", which is the only question being asked at
     that moment. Port 1 is refused immediately, so this needs no server and
     costs no wall clock. */
  const config = parts({ port: 1 });

  /* The opt-in the guard above demands, because this test DOES want to reach
     the connect path. Port 1 is what makes that safe: there is nothing there
     to reach, so the only thing being exercised is the error. */
  process.env.KHIPU_TEST_POSTGRES = "1";

  const err = await withPostgresClient(async () => "unreachable", config)
    .then(() => assert.fail("connected to a port nothing listens on"))
    .catch((e: unknown) => e as Error);

  assert.ok(err instanceof DatabaseConnectionError, `not a DatabaseConnectionError: ${err}`);
  assert.match(err.message, /127\.0\.0\.1:1/, "the message does not name the host and port");
  assert.match(err.message, /khipu/, "the message does not name the database");

  /* EVERY RENDERING OF IT, not just the message. An error is logged whole at
     least as often as it is read: `console.error(err)` prints the stack,
     a structured logger calls `JSON.stringify`, and Node's own uncaught
     handler uses `util.inspect`. The cause chain counts too — that is where
     `pg`'s own error, which saw the password, is kept. */
  const renderings = {
    message: err.message,
    stack: err.stack ?? "",
    inspect: inspect(err, { depth: 8 }),
    json: JSON.stringify(err, Object.getOwnPropertyNames(err)),
    cause: inspect(err.cause, { depth: 8 }),
  };
  for (const [how, text] of Object.entries(renderings)) {
    assert.ok(!text.includes(PASSWORD), `the password reached err.${how}`);
  }
});

test("AND A DSN'S INLINE PASSWORD DOES NOT SURFACE EITHER, which is the path that could carry it", async () => {
  /* THE DECOMPOSED FORM AND THE DSN FAIL THROUGH DIFFERENT `pg` OBJECTS. With
     parts, the password is one option among several. With a DSN it is inside
     `connectionString` — a single string that `pg` keeps on the pool options
     and that `pg-connection-string` also parks on its own errors as
     `err.input`. So "the password is absent" is a separate claim for this
     path, and the test above does not make it.

     Port 1 again: a refused socket needs no server, and the error is what is
     being asserted rather than the connection. */
  const password = "dsn-inline-password";
  const config: DatabaseConfig = {
    adapter: "postgres",
    connection: {
      kind: "dsn",
      dsn: `postgres://khipu:${password}@127.0.0.1:1/khipu?sslmode=disable`,
    },
  };

  process.env.KHIPU_TEST_POSTGRES = "1";

  const err = await withPostgresClient(async () => "unreachable", config)
    .then(() => assert.fail("connected to a port nothing listens on"))
    .catch((e: unknown) => e as Error);

  assert.ok(err instanceof DatabaseConnectionError, `not a DatabaseConnectionError: ${err}`);
  // The host and database still get named, from what `pg` parsed rather than
  // from a second grammar. `describeDatabaseConfig` deliberately refuses to.
  assert.match(err.message, /127\.0\.0\.1:1/, "the message does not name the host and port");
  assert.match(err.message, /\/khipu\b/, "the message does not name the database");

  for (const [how, text] of Object.entries({
    message: err.message,
    stack: err.stack ?? "",
    inspect: inspect(err, { depth: 8 }),
    json: JSON.stringify(err, Object.getOwnPropertyNames(err)),
    cause: inspect(err.cause, { depth: 8 }),
    causeJson: JSON.stringify(err.cause, Object.getOwnPropertyNames(err.cause ?? {})),
  })) {
    assert.ok(!text.includes(password), `the DSN's password reached err.${how}`);
    // And not the whole DSN either, which would carry it by definition.
    assert.ok(!text.includes("postgres://"), `the DSN itself reached err.${how}`);
  }
});

/* ── The variables, documented ────────────────────────────────────────────── */

/* ---------------------------------------------------------------------------
   `.env.example` IS THE ONLY PLACE THE DECOMPOSED FORM IS WRITTEN DOWN.

   An operator configuring this app reads that file; there is no settings
   screen for machine configuration and there cannot be, since the app needs
   its database before it can render anything. So a variable the resolver reads
   and the example does not mention is a variable nobody will ever set — and
   the symptom is `DATABASE_ADAPTER=postgres but there is nothing to connect
   to`, an error that names the variables it wants while the file the reader
   has open does not.

   A grep rather than a list, so that a seventh variable cannot arrive with no
   documentation behind it. Scoped to `DATABASE_*` deliberately: the rest of
   the environment predates this and is not what this ticket is answerable for.
--------------------------------------------------------------------------- */

const ROOT = process.cwd();

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(/* turbopackIgnore: true */ dir)) {
    const path = join(dir, entry);
    if (statSync(/* turbopackIgnore: true */ path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

test("EVERY `DATABASE_` VARIABLE THE CODE READS IS DOCUMENTED IN `.env.example`", () => {
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");

  const read = new Set<string>();
  for (const dir of ["src", "scripts"]) {
    for (const file of sources(join(ROOT, dir))) {
      for (const m of readFileSync(file, "utf8").matchAll(/\bDATABASE_[A-Z_]+\b/g)) {
        read.add(m[0]);
      }
    }
  }

  assert.ok(read.size >= 8, `only found ${read.size} DATABASE_ variables, which cannot be right`);
  const undocumented = [...read].filter((name) => !example.includes(name)).sort();
  assert.deepEqual(undocumented, [],
    `read by the code and absent from .env.example: ${undocumented.join(", ")}`);
});

test("AND IT DOCUMENTS WHAT `compose.yaml` ACTUALLY SETS, which was guarded only by a comment", () => {
  /* THREE COPIES OF FOUR VALUES. `compose.yaml` sets the database, the user,
     the password file and the published port; `.env.example` documents the
     same four for an operator to paste into `.env.local`; and the live tests
     needed them a third time to know where to connect. Kept in step by a
     comment, the failure is that `docker compose up` serves a database the
     documented configuration cannot reach — and the live suite would report
     that as "no Postgres answering", which is the one thing it must not say
     about a server that is running.

     The third copy is gone: `src/db/__live__/postgres.test.ts` reads
     `compose.yaml`, because that is the server it connects to. This closes the
     second, and it needs no Postgres to do it. */
  const compose = readFileSync(join(ROOT, "compose.yaml"), "utf8");
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");

  const value = (pattern: RegExp, what: string) => {
    const found = pattern.exec(compose)?.[1];
    assert.ok(found, `compose.yaml no longer says ${what}`);
    return found;
  };

  const documented: Record<string, string> = {
    DATABASE_NAME: value(/POSTGRES_DB:\s*(\S+)/, "POSTGRES_DB"),
    DATABASE_USERNAME: value(/POSTGRES_USER:\s*(\S+)/, "POSTGRES_USER"),
    DATABASE_PORT: value(/-\s*"[\d.]+:(\d+):5432"/, "which host port it publishes"),
    DATABASE_HOST: value(/-\s*"([\d.]+):\d+:5432"/, "which interface it publishes on"),
    DATABASE_PASSWORD_FILE: value(/file:\s*\.\/(\S+)/, "where the password secret comes from"),
  };

  for (const [variable, expected] of Object.entries(documented)) {
    assert.ok(example.includes(`${variable}=${expected}`),
      `compose.yaml gives ${variable}=${expected}, and .env.example does not document that value`);
  }

  /* And the server really does read its password from a file rather than from
     `POSTGRES_PASSWORD` — which is the point of the compose file rather than a
     detail of it: `DATABASE_PASSWORD_FILE` is the path Swarm and Kubernetes
     take, and a production path no developer exercises is one that breaks on
     the day it matters. */
  assert.match(compose, /POSTGRES_PASSWORD_FILE:/);
  assert.ok(!/^\s*POSTGRES_PASSWORD:/m.test(compose),
    "compose.yaml sets POSTGRES_PASSWORD, so the password-file branch is never exercised locally");
});

test("and it says SQLite is the default, so a checkout that sets nothing knows it needs nothing", () => {
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");
  assert.match(example, /SQLITE IS THE DEFAULT/);
  // The commands that bring the compose Postgres up and migrate it.
  assert.match(example, /npm run migrate:pg/);
});
