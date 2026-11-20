/**
 * The SQLite connection. The only module in the application that opens one.
 *
 * IT LIVES INSIDE THE ADAPTER SINCE khipu-private#149, AND THE MOVE IS THE TICKET RATHER
 * THAN A TIDY-UP. It used to be `src/db/index.ts`, above both adapters, which
 * meant the module every route reaches for the schema version also held a
 * static `import Database from "better-sqlite3"` — so the native module was in
 * the production image whatever `DATABASE_ADAPTER` said, and ADR-0004's
 * mechanism ("excluding it from the production image is sufficient to guarantee
 * the SQLite adapter is unreachable there") was false while everything looked
 * right. Nothing above `src/storage/` imports this file; `src/storage/index.ts`
 * reaches the adapter through a dynamic `import()`, and `./index.ts` and its
 * three siblings are the only importers.
 *
 * THERE IS NO LONGER A POSTGRES BRANCH, AND ITS ABSENCE IS THE POINT. The
 * previous version of this module handed back a Proxy that threw on every
 * property under `DATABASE_ADAPTER=postgres`, because `Scope` carried this
 * object and 275 synchronous call sites read it. Every one of those is on the
 * repository port now, so the honest arrangement is that this file is simply
 * not loaded on that adapter — a module that cannot be reached is a better
 * boundary than an object that refuses.
 *
 * IT IS STILL NOT MARKED `server-only`, for the reason it never was: the libs
 * above it are shared with the CLI scripts in `scripts/`, which run under tsx
 * rather than the Next bundler and would throw on that import. Client
 * components cannot reach it anyway — it pulls in `node:fs` and a native
 * module, which fail to bundle for the browser — so the boundary is the module
 * graph, which is what `adapter-boundaries.test.ts` walks.
 */
import { basename, dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { syncAllocationsView } from "@/db/allocations";
import { DEFAULT_SQLITE_PATH, resolveDatabaseConfig } from "@/db/config";

/* WHICH FILE, ASKED OF THE RESOLVER AND NOT OF `process.env`. `src/db/config.ts`
   refuses a half-configured environment — a DSN with no `DATABASE_ADAPTER`, or
   both connection forms at once — and reading `KHIPU_DB` directly here would
   hand such an operator a local SQLite file while they watched an untouched
   Postgres. That is the exact failure that module exists to prevent. */
const config = resolveDatabaseConfig();


/* ---------------------------------------------------------------------------
   A TEST RUN MAY NOT OPEN THE REAL DATABASE. Ever.

   This has now happened twice. The unit suite creates users, accounts and
   transactions at module scope, and `npm run test:unit` points KHIPU_DB at a
   throwaway file — but the moment anyone runs `npx tsx --test <file>` directly
   to iterate on one test, that variable is unset and the default is the real
   financial database. Twenty-one fixture rows and three fake users landed in
   it. Nothing was destroyed, because every row is scoped by user id, and it
   was still an hour of checking to be sure.

   The fix is not discipline, it is refusal. Node sets NODE_TEST_CONTEXT for
   anything under the test runner, so the condition is knowable, and the error
   says exactly which command to run instead.

   AND THE CONDITION IS THE PATH ABOUT TO BE OPENED, NOT THE VARIABLE IT CAME
   FROM. This guard used to read `!process.env.KHIPU_DB`, which held only while
   the path was that variable verbatim. Once it goes through the resolver they
   are no longer the same question: `KHIPU_DB="  "` is truthy to the guard and
   blank to the resolver, so the refusal passed and the default — this
   database — was opened. A guard that asks what is about to be opened cannot
   drift from what is about to be opened.

   AND IT IS THE PATH RESOLVED, NOT THE STRING COMPARED. The version before
   this one asked `path === DEFAULT_SQLITE_PATH`, which is a string compare
   against `"./data/khipu.db"` — and the resolver hands back `KHIPU_DB`
   verbatim, so four ways of naming the same file went four different ways:

     REFUSED  ./data/khipu.db
     ALLOWED  data/khipu.db
     ALLOWED  ./data/./khipu.db
     ALLOWED  /absolute/path/to/khipu.db

   `KHIPU_DB=data/khipu.db npx tsx --test <file>` therefore opened the real
   financial database, which is the same hole in a new shape: a guard asking
   about a SPELLING rather than about a file.

   AND `resolve()` ALONE WAS NOT ENOUGH EITHER, which the test for this found
   rather than a reviewer. `resolve` expands `.`, `..` and a relative prefix
   but does not follow a symlink, so two names for one file can still differ —
   and that is not exotic: on macOS `/tmp` and `/var` are both symlinks into
   `/private`, so an absolute path under either compares unequal to the same
   file reached through `process.cwd()`. A checkout under a symlinked home
   directory has the same shape.

   SO THE LONGEST EXISTING PREFIX IS CANONICALISED AND THE REST IS APPENDED.
   `realpathSync` on the whole path would be the obvious answer and it THROWS
   on a path that does not exist — which is the normal case here, because the
   throwaway test database is created by the very call this guard protects.
   Canonicalising only `dirname(path)` was the second attempt and was not
   enough either: in the test for this, NEITHER the file nor its directory
   exists, both sides fall back to the unresolved form, and one of them still
   carries `/var` while the other carries `/private/var`. Walking up to the
   nearest directory that does exist always answers, because `/` always does,
   and the components below it cannot be symlinks to anything — they are not
   there.

   NORMALISING IN THE RESOLVER WAS THE OTHER OPTION AND WAS REJECTED.
   `./config.ts` is pure and parameterised on purpose — environment in, config
   out, every branch reachable with no filesystem — and `resolve()` reads
   `process.cwd()`, so a resolver that normalised would answer differently
   depending on where the process was started. It would also make
   `describeDatabaseConfig` print an absolute path back to an operator who
   typed a relative one. This is the only place in the app that COMPARES two
   paths; everywhere else opens one, and an unresolved relative path opens
   correctly. So the normalisation belongs at the comparison.
--------------------------------------------------------------------------- */

/**
 * One name for one file, as far as that can be answered without opening it.
 *
 * Used only to compare two paths. See the block comment above for why the
 * directory is canonicalised and the basename is not.
 */
function canonical(path: string): string {
  const full = resolve(path);
  let dir = dirname(full);
  const below = [basename(full)];

  for (;;) {
    try {
      /* THE `turbopackIgnore` IS LOAD-BEARING, for the reason `./config.ts`
         and `src/lib/crypto.ts` both spell out at length: this path comes from
         an environment variable, Turbopack cannot evaluate it, and it responds
         by tracing the whole project into the bundle of any route that reaches
         here. A database path is runtime state and never a build input. */
      return join(realpathSync(/* turbopackIgnore: true */ dir), ...below);
    } catch {
      const parent = dirname(dir);
      // `dirname("/")` is `"/"`, which is the only way this loop ends without
      // an answer — and it cannot happen, because the root always resolves.
      if (parent === dir) return full;
      below.unshift(basename(dir));
      dir = parent;
    }
  }
}

function sqliteDb(path: string) {
  if (process.env.NODE_TEST_CONTEXT && canonical(path) === canonical(DEFAULT_SQLITE_PATH)) {
    throw new Error(
      "Refusing to open the real database from a test run.\n" +
      "Use `npm run test:unit`, which points KHIPU_DB at a throwaway file, or set\n" +
      "KHIPU_DB=.tmp/test.db yourself when running a single test file.",
    );
  }

  /* Next dev reloads modules; keep one connection across HMR.
   *
   * AND THE PATH IS PARKED WITH IT, because keying on existence alone is the
   * bug `postgresPool` already had and fixed: it cached before it refused, so
   * once a pool existed a later differently-configured call got the old one.
   * This had the same shape one file over — a dev session or a script that
   * repoints `KHIPU_DB` and re-imports this module got the connection to the
   * PREVIOUS file, silently, while every log line said the new path. That is
   * the same class as the trap AGENTS.md records about a script repointing
   * `KHIPU_DB` and a hoisted static import reaching the database first.
   *
   * A cache that answers a question the caller was not entitled to ask is worse
   * than no cache. `src/storage/index.ts` parks its adapter name for exactly
   * this reason and cites this file as the precedent, which it now is. */
  const g = globalThis as unknown as {
    __khipuDb?: { path: string; sqlite: Database.Database };
  };
  const parked = g.__khipuDb;
  const sqlite = parked?.path === path ? parked.sqlite : new Database(path);
  if (process.env.NODE_ENV !== "production") g.__khipuDb = { path, sqlite };

  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  // Wait for a writer rather than failing instantly.
  //
  // WAL lets readers and one writer coexist, but a SECOND writer gets
  // SQLITE_BUSY immediately — with no timeout, `npm run import` while the dev
  // server happens to be writing simply throws "database is locked" and loses
  // the run. Five seconds is far longer than any transaction here takes and
  // turns a race into a short wait.
  //
  // None of the three carries over to Postgres, and `./pg.ts` says why for
  // each — this one in particular does NOT become `lock_timeout`.
  sqlite.pragma("busy_timeout = 5000");

  /* The allocations view, created alongside the connection.
   *
   * `drizzle-kit push` manages tables and not views, so a view defined only in a
   * migration would never be generated — and every query reading it would fail
   * with "no such table" on a freshly pushed database. Creating it here makes it
   * impossible for a connection to exist without it.
   *
   * ONLY ONCE ITS TABLE EXISTS, and that condition is not paranoia. SQLite does
   * not validate a view's body at creation time: CREATE VIEW over a missing
   * table succeeds happily and fails later, when queried. Creating it
   * unconditionally on a database that predates splits therefore produced a
   * permanently broken view — and `drizzle-kit push` then HUNG on introspection,
   * because pulling the schema means reading every object including this one.
   * A try/catch around the create cannot help: nothing throws.
   *
   * So: check for the tables first. On a database that predates them the view is
   * simply absent until `db:push` creates them, and the next connection adds it.
   *
   * And it is VERSIONED rather than `CREATE VIEW IF NOT EXISTS`, because that is
   * idempotent in the useless direction: on a database that already holds the
   * previous view it succeeds, changes nothing, and leaves the old shape behind.
   * `syncAllocationsView` recognises a stale view by a marker comment and
   * replaces it. Both checks live in it now, rather than half here.
   *
   * THIS WHOLE MECHANISM IS SQLITE-ONLY AND MUST STAY THAT WAY, which is what
   * khipu-private#149 finally made structural. It used to live in an `if` inside a module
   * above both adapters, so "reachable only from the SQLite adapter" was a
   * property of a branch; it is now a property of the directory, and
   * `adapter-boundaries.test.ts` refutes every static path to it from the
   * Postgres side. Postgres validates a view body at `CREATE VIEW`, so the
   * detect-stale-and-replace machinery has no counterpart there and the view is
   * an ordinary line in the migration chain. Carrying a workaround for a SQLite
   * defect into a database that does not have it is the one thing ADR-0004 names
   * as unacceptable. */
  syncAllocationsView(sqlite);

  return drizzle(sqlite, { schema });
}

/* ---------------------------------------------------------------------------
   LOADING THIS MODULE OPENS NOTHING. THE FIRST QUERY DOES.

   IMPORTING IS NOT USING, AND CONFLATING THE TWO BROKE A REAL TEST.
   `async-only.test.ts` imports BOTH adapters to compare their method surfaces —
   it builds a store for a throwaway user, calls nothing, and asserts that every
   method is written `async`. That test has to run on both adapters, so under
   `DATABASE_ADAPTER=postgres` it imports this module; an eager connection here
   therefore either opened a SQLite file the operator never asked for, or — with
   the adapter check this replaced — threw and took the test with it.

   IT ALSO MOVES THE REFUSAL TO WHERE THE HARM IS. The danger under
   `DATABASE_ADAPTER=postgres` was never that a module was evaluated; it is a
   second database quietly appearing on disk beside the one being read. Deferring
   makes the check fire at exactly that moment and not before.

   AND IT IS THE PROPERTY THE OLD ARRANGEMENT HAPPENED TO HAVE. `src/db/index.ts`
   handed back a refusing Proxy on the Postgres branch and opened no file, which
   is why the surface comparison worked at all. khipu-private#149 deleted the Proxy because
   there were 275 call sites that needed an OBJECT they could not have; what is
   below is not that. It forwards to a real connection and is invisible once one
   exists.

   THE WARNING IN AGENTS.md STILL APPLIES, ONE DIRECTORY OVER AND ONE STEP
   LATER. "`@/db` opens `KHIPU_DB` at MODULE EVALUATION" is why a script
   repointing the database must dynamic-import anything that reaches it. The open
   now happens on the first repository CALL rather than on the first import —
   later, but still once, and still from whatever `KHIPU_DB` said at that moment.
   A script that repoints and then queries is still a script that must repoint
   first.
--------------------------------------------------------------------------- */

let opened: ReturnType<typeof sqliteDb> | undefined;

function connection(): ReturnType<typeof sqliteDb> {
  if (opened) return opened;

  /* THE WRONG ADAPTER IS A THROW RATHER THAN A SILENT OPEN. Nothing should reach
     a query here under `DATABASE_ADAPTER=postgres` — `src/storage/index.ts`
     picks the other adapter and `adapter-boundaries.test.ts` refutes every
     static path to here from the Postgres one. If both of those are ever wrong,
     the symptom should be a sentence naming the contradiction rather than a
     second database on disk that nobody is reading. */
  if (config.adapter !== "sqlite") {
    throw new Error(
      `The SQLite connection was queried under DATABASE_ADAPTER=${config.adapter}. `
      + "Nothing outside src/storage/sqlite/ should reach this module, and the "
      + "adapter selector in src/storage/index.ts should not have chosen it.",
    );
  }

  return (opened = sqliteDb(config.path));
}

/**
 * The connection, as every repository in this directory reads it.
 *
 * A FORWARDING PROXY AND NOT A `db()` CALL, because the alternative is editing
 * roughly eight hundred call sites in four files to gain nothing a reader would
 * notice. The surface is Drizzle's and grows with it, so a hand-written
 * forwarder would go stale silently.
 *
 * THE METHOD IS BOUND TO THE REAL CONNECTION. Drizzle's query builders use
 * `this`; handing back an unbound function would make `this` the proxy, and the
 * failure would surface deep inside the builder rather than here.
 */
export const db: ReturnType<typeof sqliteDb> = new Proxy(
  {} as ReturnType<typeof sqliteDb>,
  {
    get(_target, property) {
      const real = connection() as unknown as Record<string | symbol, unknown>;
      const value = real[property];
      return typeof value === "function" ? value.bind(real) : value;
    },
  },
);
