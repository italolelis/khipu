/**
 * The Postgres connection pool, and connection failures that explain themselves.
 *
 * THE POOL IS OWNED HERE RATHER THAN BY `./index.ts`, which is the seam
 * ADR-0004 asks for: the repositories arriving in khipu-private#142 need a pool, the
 * migration job needs a pool, and `./index.ts` is the SQLite client module
 * that neither of them should have to import. Nothing in this file knows what
 * a query means.
 *
 * BUT THE CROSS-RELOAD SINGLETON SURVIVES, and it is not a micro-optimisation.
 * Next's dev server re-evaluates a module every time a file it depends on is
 * saved. A plain module-level `new Pool()` therefore builds a NEW pool on
 * every keystroke-and-save, each one holding its own idle connections, and the
 * old ones are unreachable so nothing ever calls `end()` on them. The
 * observable result is a dev session that works for twenty minutes and then
 * answers every page with "too many clients already" — a failure that looks
 * like a Postgres misconfiguration and is not. `globalThis` outlives module
 * evaluation, so a pool parked there is found again by the next copy of this
 * module. `./index.ts` has held `__khipuDb` for the same reason for as long as
 * there has been a dev server.
 *
 * MEASURED, RATHER THAN REASONED ABOUT. With the two `g.__khipuPgPool` lines
 * below removed and the dev server saved four times,
 * `SELECT count(*) FROM pg_stat_activity WHERE application_name = 'khipu'`
 * went 1, 2, 3, 4, 5 — exactly one orphaned pool per save. With them it stays
 * at 1. That is the whole test, and it is why `application_name` is set.
 *
 * IT IS PARKED IN PRODUCTION TOO, and the version that was not is the worst
 * bug this file has had. The reasoning used to be that "production evaluates a
 * module once, so the global would only be a way for two
 * independently-configured pools to silently become one", mirroring
 * `__khipuDb`. Both halves are wrong here.
 *
 * The global is not a cross-reload trick in this function — it is the ONLY
 * store it has. `withPostgresClient` calls `postgresPool` on every checkout, so
 * with the park switched off each QUERY built a fresh pool of up to ten
 * connections and dropped it unreachable. That is not a missing optimisation,
 * it is a missing singleton. Measured in the distroless image against the
 * compose Postgres: one request to `/` opened 61 connections and the next page
 * load exhausted `max_connections`, after which every route answered "sorry,
 * too many clients already" — the exact failure this header describes two
 * paragraphs up as looking like a Postgres misconfiguration and not being one.
 * ADR-0004 asks for one pool of ten and calls it generous at one user.
 *
 * And a bundled build does NOT evaluate a module once: Next duplicates this
 * file into the route chunks that reach it, so even a correct per-module
 * singleton would be one per route.
 *
 * WHY THE OLD RISK IS STILL COVERED. Two differently-configured pools becoming
 * one is a real hazard, and it is held off by the adapter refusal in
 * `postgresPool` before the cache is consulted, and by `endPostgresPool` for
 * anything that legitimately re-targets — which is tests and scripts, never the
 * app, whose configuration is resolved once from the environment.
 *
 * `pg-pool.test.ts` § "AND IN PRODUCTION TOO" is the guard. The three singleton
 * assertions that already existed all passed throughout, because the unit suite
 * never runs as production — they asserted the one configuration where the
 * cache was switched on.
 *
 * NONE OF THE THREE SQLITE PRAGMAS CARRIES OVER, and each one is absent for a
 * different reason rather than by oversight:
 *
 *   - `foreign_keys = ON` — Postgres has no such switch. A declared foreign
 *     key is always enforced; there is no "off" to turn off.
 *   - `journal_mode = WAL` — Postgres has written ahead since long before this
 *     app existed. There is nothing to set.
 *   - `busy_timeout = 5000` — this one looks like it should map onto
 *     `lock_timeout` and deliberately does not. It exists because a SECOND
 *     SQLite writer is refused INSTANTLY with SQLITE_BUSY, so `npm run import`
 *     during a dev-server write simply lost the run. Postgres queues a writer
 *     behind the lock it is waiting for instead of refusing it, so the failure
 *     the pragma was added for cannot happen here — and `lock_timeout` would
 *     invert it, turning a wait that currently succeeds into an error. Same
 *     for `statement_timeout`: `npm run backfill` legitimately runs for
 *     minutes, and a timeout generous enough for it is too generous to catch
 *     anything.
 *
 * WHAT IS SET INSTEAD IS A CONNECT TIMEOUT, because that is the one thing that
 * actually goes wrong at one user: a `DATABASE_HOST` that does not answer.
 * Without it a TCP connect to an unroutable address hangs for the kernel's own
 * retry budget — over a minute — and the app reports nothing at all in the
 * meantime, which reads as a hung app rather than as a wrong host.
 *
 * A TEST RUN IS REFUSED UNLESS IT OPTED IN, which is the Postgres half of the
 * refusal `./index.ts` has had for SQLite since fixture rows landed in a real
 * financial history. It is shaped the other way round because Postgres has no
 * default to recognise; the long version is above `refuseTestRunWithoutOptIn`.
 *
 * ERRORS NAME THE HOST AND THE DATABASE AND NEVER THE PASSWORD. `pg`'s own
 * messages name one or the other and never both: a refused password says
 * `password authentication failed for user "khipu"` with no host in it, and a
 * refused connection says `connect ECONNREFUSED 127.0.0.1:5432` with no
 * database in it. Neither is enough to tell "the app is pointed at the wrong
 * Postgres" from "the password is stale", which is the whole question an
 * operator has at that moment. So both are wrapped.
 */
import { Client, Pool, type PoolClient } from "pg";
import {
  describeDatabaseConfig,
  resolveDatabaseConfig,
  type DatabaseConfig,
  type PostgresDsn,
  type PostgresParts,
} from "./config";
import { currentVersion, pgDriver, type Version } from "./migrate";

/**
 * Generous at one user, and the number is from ADR-0004.
 *
 * The dev server, a migration job and an import script running at once is
 * three connections. Ten is headroom; a hundred is a way to discover
 * `max_connections` in production.
 */
const MAX_CLIENTS = 10;

/**
 * Long enough for DNS and a TLS handshake to a self-hosted deployment, short enough that a
 * wrong host is reported rather than waited out.
 */
const CONNECT_TIMEOUT_MS = 10_000;

/**
 * How long an unused connection is kept.
 *
 * Postgres charges a backend process per connection, and this app is idle most
 * of the time — the dev server holding ten warm backends overnight is pure
 * cost. Thirty seconds is long enough that a page render does not pay for a
 * handshake and short enough that a closed laptop is not holding the server's
 * connection budget.
 */
const IDLE_TIMEOUT_MS = 30_000;

/** A Postgres that could not be reached, or that refused the credentials. */
export class DatabaseConnectionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DatabaseConnectionError";
  }
}

/**
 * The host, port and database a connection is aimed at, as prose.
 *
 * `describeDatabaseConfig` already does this for the decomposed form and
 * deliberately refuses to for a DSN, because a DSN embeds its own password and
 * printing the string would write a credential into every startup log. But an
 * operator debugging a DSN needs the host and the database as much as anybody,
 * so the answer is to ask the DRIVER what it parsed rather than to parse it
 * here: `new Client()` resolves its connection parameters in its constructor
 * and never opens a socket, so the host below is by construction the host `pg`
 * will dial. Writing a second connection-string grammar in this repo — one
 * that has to agree with `pg` about sslmode, unix sockets, multiple hosts and
 * percent-encoding — is exactly what `./config.ts` refuses to do, and the
 * first disagreement would be an error message naming the wrong database.
 *
 * THE CLIENT IS READ FIELD BY FIELD AND NEVER LOGGED WHOLE. `client.password`
 * holds the plaintext, so `util.inspect` of one would undo the entire point of
 * `Secret`.
 */
export function describePostgresTarget(connection: PostgresDsn | PostgresParts): string {
  if (connection.kind === "parts") {
    const { host, port, database, user } = connection;
    return `${host}:${port}/${database} as ${user}`;
  }
  const parsed = new Client({ connectionString: connection.dsn });
  return `${parsed.host}:${parsed.port}/${parsed.database} as ${parsed.user}`;
}

/** The pool options `pg` needs, with the password revealed at the last moment. */
function poolOptions(connection: PostgresDsn | PostgresParts) {
  const shared = {
    max: MAX_CLIENTS,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    /** The name `pg_stat_activity` shows, so a stray pool can be identified. */
    application_name: "khipu",
    /* A POOL IS NEVER THE REASON A PROCESS STAYS ALIVE.
     *
     * `pg` keeps an idle client's socket referenced, so the event loop has work
     * to do until `idleTimeoutMillis` expires — which means any process that
     * reaches Postgres and then finishes hangs for THIRTY SECONDS after its
     * last query. Found by the Postgres side of the parity suite: one test
     * file's assertions took 200ms and the file took 30.6s, and 162 files at
     * half a minute each is a command nobody would run twice. `npm run import`
     * and `npm run prices` have the same shape and would have grown the same
     * pause the first time either ran against Postgres.
     *
     * `allowExitOnIdle` UNREFS THOSE SOCKETS, so an idle pool stops counting as
     * work. It costs the server nothing: a Next process stays alive because it
     * is LISTENING, which is a referenced handle of its own, and a process with
     * nothing else to do ought to exit.
     *
     * THE ALTERNATIVE WAS AN `after` HOOK IN EVERY TEST FILE calling
     * `endPostgresPool`, and it fails the criterion this exists to serve: "any
     * existing test can be run against either adapter by setting one
     * environment variable". A hook in 50 files is not one variable, and the
     * one file that forgot it would hang the suite for half a minute with
     * nothing to say why. */
    allowExitOnIdle: true,
  };
  if (connection.kind === "dsn") return { ...shared, connectionString: connection.dsn };
  return {
    ...shared,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    /* The one `reveal()` in the application, which is the point of the type:
       grep for it and this line is the entire list of places a database
       password becomes a string. */
    password: connection.password.reveal(),
  };
}

/* ---------------------------------------------------------------------------
   A TEST RUN MAY NOT REACH A POSTGRES IT WAS NOT TOLD IT COULD.

   `./index.ts` has refused to open the real SQLITE database from a test run
   since the day fixture rows landed in a real financial history, and that
   guard asks one question: is the path about to be opened the default one.
   Postgres has no equivalent question, because it has no default — the
   resolver refuses to invent a host. So the guard has to be the other way
   round: a test run reaches Postgres only when something SAID it could.

   WITHOUT THIS, `schemaVersion()` UNDER A TEST RUN ISSUES DDL. The path is
   short and it is not hypothetical: `@/db` → `schemaVersion()` →
   `currentVersion` → `pgDriver.ensureTable`, which is
   `CREATE TABLE IF NOT EXISTS "schema_migrations"` against whatever Postgres
   the shell happens to be pointing at. It needs host, name, user and password
   exported, which is exactly the state of a shell belonging to somebody
   developing against a remote Postgres.

   THE OPT-IN IS A VARIABLE AND NOT A HEURISTIC, for the same reason `KHIPU_DB`
   is. "Refuse anything that looks like production" needs a definition of
   production, and every definition available here — not localhost, not
   127.0.0.1, no `test` in the database name — is a guess that is wrong in one
   direction or the other. `npm run test:pg` sets the variable; anybody else
   who means it can too, and then it is written down in the command they ran.

   IT GUARDS THE CHECKOUT AND NOT THE POOL. Building a pool opens nothing, so
   `./index.ts` may still create one under a test run — which is what keeps the
   startup test in `db-config.test.ts` able to assert that the module
   evaluates. The refusal is at the point a connection is actually taken.
--------------------------------------------------------------------------- */

/** What `npm run test:pg` sets to say a test run may reach this Postgres. */
const TEST_OPT_IN = "KHIPU_TEST_POSTGRES";

function refuseTestRunWithoutOptIn(config: DatabaseConfig): void {
  if (!process.env.NODE_TEST_CONTEXT) return;
  if (process.env[TEST_OPT_IN]) return;
  throw new DatabaseConnectionError(
    "Refusing to connect to Postgres from a test run.\n"
    + `The configuration says ${describeDatabaseConfig(config)}, and unlike SQLite there is\n`
    + "no throwaway-Postgres convention for a test to fall back on — so a run that was not\n"
    + "told which server is safe is assumed to be pointed at a real one.\n"
    + `Use \`npm run test:pg\`, which sets ${TEST_OPT_IN}=1, or unset DATABASE_ADAPTER to use SQLite.`,
  );
}

/** Parked across dev-server reloads. See the block comment. */
const g = globalThis as unknown as { __khipuPgPool?: Pool };

/**
 * The pool, created once per process and once per dev session.
 *
 * Creating a pool opens NOTHING — `pg` connects on the first checkout — so
 * calling this at module scope costs a few objects and cannot fail on a
 * Postgres that is down.
 */
export function postgresPool(config: DatabaseConfig = resolveDatabaseConfig()): Pool {
  /* THE REFUSAL COMES BEFORE THE CACHE, and the two lines were the wrong way
     round. A parked pool was returned first, so once one existed a later
     sqlite-configured call got a live Postgres pool instead of the refusal —
     reachable in a dev session that changes `DATABASE_ADAPTER` on a reload,
     and in any test that flips configuration. A cache that answers a question
     the caller was not entitled to ask is worse than no cache. */
  if (config.adapter !== "postgres") {
    throw new DatabaseConnectionError(
      `a Postgres pool was asked for while the configuration says ${describeDatabaseConfig(config)}. `
      + "Set DATABASE_ADAPTER=postgres.",
    );
  }

  const existing = g.__khipuPgPool;
  if (existing) return existing;

  const pool = new Pool(poolOptions(config.connection));

  /* A POOL WITH NO `error` LISTENER TAKES THE PROCESS DOWN. `pg` emits this on
     an IDLE client — the database restarted, the network dropped, an admin ran
     `pg_terminate_backend` — and an unhandled `error` event on an EventEmitter
     is an uncaught exception in Node. So a production Postgres being restarted
     would kill the app rather than costing it one connection, which the pool
     is perfectly capable of replacing on the next checkout. Logged rather than
     swallowed: it is the only trace that the database went away. */
  pool.on("error", (err) => {
    console.error(
      `postgres at ${describePostgresTarget(config.connection)} dropped an idle `
      + `connection: ${err.message}`,
    );
  });

  g.__khipuPgPool = pool;
  return pool;
}

/** Close the pool, and forget it, so the next call builds a fresh one. */
export async function endPostgresPool(): Promise<void> {
  const pool = g.__khipuPgPool;
  g.__khipuPgPool = undefined;
  await pool?.end();
}

/**
 * Run something on one connection, and explain a connection failure.
 *
 * ONE CONNECTION FOR THE WHOLE CALLBACK, which is what `pgDriver` requires and
 * why this is the only way this module hands out a client: `BEGIN` and the
 * statements after it have to land on the same backend, and `pool.query` makes
 * no such promise.
 */
export async function withPostgresClient<T>(
  run: (client: PoolClient) => Promise<T>,
  config: DatabaseConfig = resolveDatabaseConfig(),
): Promise<T> {
  refuseTestRunWithoutOptIn(config);
  const pool = postgresPool(config);
  const target = config.adapter === "postgres"
    ? describePostgresTarget(config.connection)
    : describeDatabaseConfig(config);

  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    /* THE CAUSE IS THE DRIVER'S ERROR AND CARRIES NO CREDENTIAL. Checked
       against `pg` 8: a wrong password, a refused port, an unresolvable host
       and a missing database all produce errors whose message, stack and own
       properties are free of the password. What would leak it is putting the
       POOL or a CLIENT in here — `pool.options.password` and
       `client.password` are both plaintext — so neither is. */
    throw new DatabaseConnectionError(
      `postgres at ${target} could not be reached: ${(err as Error).message}. `
      + "The password is deliberately not in this message — check "
      + "DATABASE_PASSWORD_FILE, DATABASE_PASSWORD or DATABASE_DSN rather than "
      + "looking for it in a log.",
      { cause: err },
    );
  }

  try {
    return await run(client);
  } finally {
    // Back to the pool even when the callback threw, or the pool leaks a slot
    // per failure and the tenth one hangs until the connect timeout.
    client.release();
  }
}

/**
 * What `schema_migrations` in the Postgres says, or `undefined` for none.
 *
 * `currentVersion` creates the table if it is absent, so an empty Postgres
 * answers `undefined` rather than failing — which is the honest answer to
 * "which migrations have been applied" on a database where none have.
 */
export async function postgresSchemaVersion(
  config: DatabaseConfig = resolveDatabaseConfig(),
): Promise<Version | undefined> {
  return withPostgresClient((client) => currentVersion(pgDriver(client)), config);
}
