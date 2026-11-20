import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { inspect } from "node:util";
import { join } from "node:path";
import {
  DECOMPOSED as DECOMPOSED_VARIABLES,
  DatabaseConfigError,
  describeDatabaseConfig,
  DEFAULT_SQLITE_PATH,
  resolveDatabaseConfig,
  type DatabaseConfig,
} from "@/db/config";

/** tsx's own CLI entry, resolved rather than assumed to be on PATH. */
const tsx = () => createRequire(import.meta.url).resolve("tsx/cli");

/** Captured before any test changes directory out from under it. */
const REPO = process.cwd();

/* ---------------------------------------------------------------------------
   How the operator says which database to use, and what happens when they
   contradict themselves.

   THE FAILURE THIS IS WRITTEN AGAINST IS A HALF-CONFIGURATION. A DSN pasted in
   alongside a leftover `DATABASE_HOST` connects to whichever the resolver
   happened to prefer, and the operator then debugs a connection built half
   from one source and half from the other — against, quite possibly, the wrong
   database, with the right one sitting unused in the environment. So there is
   no precedence rule between the two forms: supplying both is refused, which
   is the same shape as `KHIPU_KEY` vs `KHIPU_KEYFILE`, which are also never
   merged.

   The password is the sharp edge and it has its own section at the bottom. It
   arrives from a file because that is how Swarm and Kubernetes hand out
   secrets, a file that cannot be read is a startup failure rather than a
   password-less connection attempt, and the value must not turn up in a log
   line or an error message — including the one complaining about the
   configuration it came from.

   NO FILESYSTEM AND NO DATABASE. The environment is a parameter and the
   password-file read is injected, so "missing" and "unreadable" are two
   distinct cases here rather than two chmod calls fighting the test runner.
--------------------------------------------------------------------------- */

/** A reader that fails the way an absent file does. */
const missing = (path: string) => {
  throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
};

/** A reader that fails the way a file mounted for another uid does. */
const unreadable = (path: string) => {
  throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES" });
};

/**
 * Run a resolution that must be refused, and hand back the complaint.
 *
 * The message is half of what is being asserted in each of these: an error
 * that does not name the variable the operator has to change leaves them
 * reading this file to find out.
 */
function refuses(resolve: () => unknown): DatabaseConfigError {
  try {
    resolve();
  } catch (err) {
    assert.ok(err instanceof DatabaseConfigError, `not a DatabaseConfigError: ${err}`);
    return err;
  }
  return assert.fail("the environment was contradictory and resolved without complaint");
}

/** A reader that returns the same contents for any path. */
const reads = (contents: string) => () => contents;

/** The decomposed form, complete, so a test can vary one variable at a time. */
const DECOMPOSED = {
  DATABASE_ADAPTER: "postgres",
  DATABASE_HOST: "db.internal",
  DATABASE_PORT: "5433",
  DATABASE_NAME: "khipu",
  DATABASE_USERNAME: "khipu",
  DATABASE_PASSWORD: "hunter2",
};

/** Narrows without an `as`, so a failure reads as a wrong adapter. */
function postgres(config: DatabaseConfig) {
  assert.equal(config.adapter, "postgres");
  assert.ok(config.adapter === "postgres");
  return config;
}

/* ── The adapter ─────────────────────────────────────────────────────────── */

test("AN EMPTY ENVIRONMENT IS SQLITE AT THE OLD PATH, so every existing checkout keeps working", () => {
  const config = resolveDatabaseConfig({});
  assert.equal(config.adapter, "sqlite");
  assert.ok(config.adapter === "sqlite");
  assert.equal(config.path, "./data/khipu.db");
});

test("an unknown adapter is refused with the values it would have accepted", () => {
  const err = refuses(() => resolveDatabaseConfig({ DATABASE_ADAPTER: "mysql" }));
  assert.match(err.message, /mysql/, "the error does not say what was rejected");
  assert.match(err.message, /sqlite/, "the error does not name sqlite as a valid value");
  assert.match(err.message, /postgres/, "the error does not name postgres as a valid value");
});

test("an adapter named `Postgres` is the adapter named `postgres`, since the case decides nothing", () => {
  const config = resolveDatabaseConfig({ DATABASE_ADAPTER: "Postgres", DATABASE_DSN: "postgres://db.internal/khipu" });
  assert.equal(config.adapter, "postgres");
});

test("KHIPU_DB KEEPS ITS NAME AND ITS MEANING, because the test-run guard is keyed off it", () => {
  const config = resolveDatabaseConfig({ KHIPU_DB: ".tmp/test.db" });
  assert.ok(config.adapter === "sqlite");
  assert.equal(config.path, ".tmp/test.db");
});

/* ---------------------------------------------------------------------------
   THE TESTS BELOW DRIVE THE REAL MODULE, SO THEY HAVE TO OWN THE WHOLE
   ENVIRONMENT AND NOT JUST THE VARIABLE THEY CARE ABOUT.

   Most of this file calls `resolveDatabaseConfig(env)` with an explicit object
   and is immune to whatever is exported. A handful drive `src/db/index.ts`
   itself — in a subprocess for the SQLite refusal, in-process for the Postgres
   startup path — and those inherit `process.env`, which is the resolver's
   actual input. Inheriting HALF a configuration sends the module down a
   different branch than the test is about.

   FOUND BY `npm run test:pg`, WHICH EXPORTS SIX `DATABASE_*` VARIABLES. Every
   subprocess test here resolved to the POSTGRES adapter, so the SQLite refusal
   they exist to prove never fired and they reported the guard as broken — the
   guard that has twice been the only thing between the unit suite and a real
   financial history. The DSN test failed the other way, on "both connection
   forms are set", because the harness's decomposed form was still there beside
   the DSN it set.

   AND IT IS NOT A HARNESS PROBLEM, WHICH IS WHY THE FIX IS HERE. `src/db/pg.ts`
   names the same shell as a real state: "It needs host, name, user and password
   exported, which is exactly the state of a shell belonging to somebody
   developing against a remote Postgres." Anybody with `DATABASE_HOST` in their
   shell was already getting these results from `npm run test:unit`, and the
   failure looked like the guard being broken rather than like an inherited
   variable.

   EVERY `DATABASE_*` GOES, BY PREFIX, RATHER THAN BY A LIST. `DECOMPOSED` is
   exported for exactly the "a seventh variable must not arrive with no test
   behind it" reason, and a list here would be an eighth place to remember. A
   prefix cannot go stale. `KHIPU_DB` is deliberately NOT cleared: it is the
   variable these tests set.
--------------------------------------------------------------------------- */

/**
 * A child's environment: nothing configured, then only what was asked for.
 *
 * THE CAST IS THE SAME ONE `./config.ts` EXPLAINS AT LENGTH. Next augments
 * `NodeJS.ProcessEnv` with a REQUIRED `NODE_ENV`, so an environment built by
 * filtering `process.env` does not satisfy it — the resolver's own
 * `Environment` type exists to avoid exactly this, and `spawnSync` wants the
 * augmented one. Nothing here invents a value for it: whatever `process.env`
 * had, this keeps.
 */
function cleanEnvironment(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("DATABASE_")),
  ) as NodeJS.ProcessEnv;
  return { ...inherited, ...overrides };
}

test("A BLANK KHIPU_DB RESOLVES TO THE REAL DATABASE, which is what the guard must catch", () => {
  /* The trap under the guard below, isolated. An empty or whitespace-only
     `KHIPU_DB` is how a shell hands over a variable it has no value for, and
     the resolver reads it as unset — so the path it returns is the real
     financial database, and any guard asking about the VARIABLE rather than
     the PATH has already been passed by then. */
  const config = resolveDatabaseConfig({ KHIPU_DB: "  " });
  assert.ok(config.adapter === "sqlite");
  assert.equal(config.path, DEFAULT_SQLITE_PATH);
});

/**
 * The module that opens the file, which khipu-private#149 moved inside the adapter.
 *
 * THE GUARD MOVED WITH THE CONNECTION AND THESE TESTS FOLLOWED IT. It used to be
 * `src/db/index.ts`; that module no longer opens anything, so probing it would
 * have left three tests passing vacuously over a module with nothing to refuse —
 * and the thing being guarded is one person's real financial history.
 */
const SQLITE_CLIENT = "src/storage/sqlite/client.ts";

/**
 * A one-line script that OPENS the database, rather than one that imports it.
 *
 * See the comment in the first test below: the connection is lazy since khipu-private#149, so
 * `import "…/client"` on its own opens nothing and would leave all three of
 * these guards passing over a module that was never asked to connect.
 */
const PROBE = (target: string) =>
  `import { db } from ${JSON.stringify(target)};\ndb.select;\n`;

test("and the SQLite client REFUSES A TEST RUN THAT WOULD OPEN IT, blank KHIPU_DB included", () => {
  /* GUARDING THE GUARD, and driving the real module rather than grepping it.
     The first version of this test matched the source for
     `NODE_TEST_CONTEXT && !process.env.KHIPU_DB`, which pinned the guard's
     TEXT and not its behaviour — and the behaviour had a hole in it: that
     condition is false for `KHIPU_DB="  "`, which the resolver reads as unset,
     so the refusal passed the run straight through to the default. The guard
     now asks what is about to be opened.

     RUN FROM A DIRECTORY WITH NO `data/` IN IT, because the default path is
     relative. If this test ever fails it must fail without having opened
     anything: from a temporary cwd the worst case is a missing file, not a
     real financial history with fixture rows in it. */
  const cwd = mkdtempSync(join(tmpdir(), "khipu-guard-"));
  try {
    const probe = join(cwd, "probe.ts");
    /* THE PROBE TOUCHES `db`, IT DOES NOT MERELY IMPORT IT. khipu-private#149 made the
       connection lazy — importing the module opens nothing, which is what lets
       `async-only.test.ts` compare both adapters' surfaces under either
       configuration — so a probe that only imported would exit zero and this
       guard would pass vacuously over a module that had not been asked for
       anything. */
    writeFileSync(probe, PROBE(join(REPO, SQLITE_CLIENT)));
    /* `--tsconfig`, because `@/db/schema` is a path alias and tsx resolves it
       relative to the config it was given rather than to the cwd — which is
       deliberately not the repo here. Without this the probe dies on
       MODULE_NOT_FOUND, which is also a non-zero exit, so the assertion below
       matches the refusal's text and not merely the status. */
    const run = spawnSync(process.execPath, [tsx(), "--tsconfig", join(REPO, "tsconfig.json"), probe], {
      cwd,
      encoding: "utf8",
      env: cleanEnvironment({ NODE_TEST_CONTEXT: "1", KHIPU_DB: "  " }),
    });
    assert.notEqual(run.status, 0, "a test run with a blank KHIPU_DB was allowed to open a database");
    assert.match(run.stderr, /Refusing to open the real database/,
      "the refusal did not fire: a blank KHIPU_DB reached the default path");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("AND IT REFUSES EVERY SPELLING OF THAT PATH, not just the one the default is written in", () => {
  /* THE HOLE THIS CLOSES WAS A STRING COMPARE. The guard asked
     `path === DEFAULT_SQLITE_PATH` against `"./data/khipu.db"`, and the
     resolver hands `KHIPU_DB` back verbatim — so `data/khipu.db`,
     `./data/./khipu.db` and the absolute path all named the same file and all
     went straight past it. `KHIPU_DB=data/khipu.db npx tsx --test <file>`
     opened the real financial database.

     SAME TEMPORARY CWD AS THE TEST ABOVE, and for the same reason twice over:
     the default path is relative, so from a directory with no `data/` in it
     the worst case if this test ever fails is a missing directory rather than
     a real financial history with fixture rows in it. The absolute variant is
     built from that temporary cwd for the same reason — pointing it at the
     REAL absolute path would be a test that opens the database it is asserting
     cannot be opened. */
  const cwd = mkdtempSync(join(tmpdir(), "khipu-guard-spellings-"));
  try {
    const probe = join(cwd, "probe.ts");
    writeFileSync(probe, PROBE(join(REPO, SQLITE_CLIENT)));

    for (const spelling of [
      "./data/khipu.db",
      "data/khipu.db",
      "./data/./khipu.db",
      "data/../data/khipu.db",
      join(cwd, "data/khipu.db"),
    ]) {
      const run = spawnSync(process.execPath, [tsx(), "--tsconfig", join(REPO, "tsconfig.json"), probe], {
        cwd,
        encoding: "utf8",
        env: cleanEnvironment({ NODE_TEST_CONTEXT: "1", KHIPU_DB: spelling }),
      });
      assert.match(run.stderr, /Refusing to open the real database/,
        `KHIPU_DB=${spelling} was allowed from a test run, and it is the real database`);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("including one reached through a symlink, which resolving the path alone does not catch", () => {
  /* `resolve()` expands `.` and `..` and nothing else, so this is a separate
     mechanism from the spellings above rather than another spelling. It is not
     a contrived case: on macOS `/tmp` and `/var` are symlinks into `/private`,
     and a checkout under a symlinked home directory has the same shape.

     THIS ONE HAS TO CREATE `data/` for the symlink to point at, so unlike the
     tests either side of it the worst case if the guard regresses is a stray
     SQLite file inside a temporary directory — still not a financial history. */
  const cwd = mkdtempSync(join(tmpdir(), "khipu-guard-symlink-"));
  try {
    mkdirSync(join(cwd, "data"));
    symlinkSync(join(cwd, "data"), join(cwd, "linked"));
    const probe = join(cwd, "probe.ts");
    writeFileSync(probe, PROBE(join(REPO, SQLITE_CLIENT)));

    const run = spawnSync(process.execPath, [tsx(), "--tsconfig", join(REPO, "tsconfig.json"), probe], {
      cwd,
      encoding: "utf8",
      env: cleanEnvironment({ NODE_TEST_CONTEXT: "1", KHIPU_DB: "linked/khipu.db" }),
    });
    assert.match(run.stderr, /Refusing to open the real database/,
      "a symlinked path to the real database was allowed from a test run");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("and a genuinely different path is still allowed, or the guard would refuse the test suite itself", () => {
  /* The other half, and it is not padding: a guard that resolved both sides
     and then compared directories, or compared basenames, would refuse
     `.tmp/test.db` too — which is the path `npm run test:unit` uses for all
     1800 of these. */
  const cwd = mkdtempSync(join(tmpdir(), "khipu-guard-allowed-"));
  try {
    const probe = join(cwd, "probe.ts");
    writeFileSync(probe, PROBE(join(REPO, SQLITE_CLIENT)));

    const run = spawnSync(process.execPath, [tsx(), "--tsconfig", join(REPO, "tsconfig.json"), probe], {
      cwd,
      encoding: "utf8",
      env: cleanEnvironment({ NODE_TEST_CONTEXT: "1", KHIPU_DB: join(cwd, "throwaway.db") }),
    });
    assert.equal(run.status, 0, `a throwaway path was refused:\n${run.stderr}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

/* ── The two connection forms ────────────────────────────────────────────── */

test("A DSN ALONE CONFIGURES POSTGRES, and arrives at the driver exactly as it was written", () => {
  const dsn = "postgres://khipu:hunter2@db.internal:5433/khipu?sslmode=require";
  const config = postgres(resolveDatabaseConfig({ DATABASE_ADAPTER: "postgres", DATABASE_DSN: dsn }));
  assert.equal(config.connection.kind, "dsn");
  assert.ok(config.connection.kind === "dsn");
  assert.equal(config.connection.dsn, dsn, "the DSN was altered on the way through");
});

test("the decomposed form alone configures Postgres too, which is how Swarm hands it out", () => {
  const config = postgres(resolveDatabaseConfig(DECOMPOSED, reads("")));
  assert.ok(config.connection.kind === "parts");
  assert.equal(config.connection.host, "db.internal");
  assert.equal(config.connection.port, 5433);
  assert.equal(config.connection.database, "khipu");
  assert.equal(config.connection.user, "khipu");
  assert.equal(config.connection.password.reveal(), "hunter2");
});

test("an omitted port is 5432, because that is the only value it was ever going to be", () => {
  const { DATABASE_PORT: _, ...env } = DECOMPOSED;
  const config = postgres(resolveDatabaseConfig(env));
  assert.ok(config.connection.kind === "parts");
  assert.equal(config.connection.port, 5432);
});

test("a port that is not a number is refused rather than handed to the driver", () => {
  const err = refuses(() =>
    resolveDatabaseConfig({ ...DECOMPOSED, DATABASE_PORT: "5433 " + "x" }));
  assert.match(err.message, /DATABASE_PORT/);
});

test("postgres with neither form is refused, so an unset DSN cannot read as an empty one", () => {
  const err = refuses(() => resolveDatabaseConfig({ DATABASE_ADAPTER: "postgres" }));
  assert.match(err.message, /DATABASE_DSN/);
  assert.match(err.message, /DATABASE_HOST/);
});

test("an incomplete decomposed form names the variable that is missing", () => {
  const { DATABASE_NAME: _, ...env } = DECOMPOSED;
  const err = refuses(() => resolveDatabaseConfig(env));
  assert.match(err.message, /DATABASE_NAME/);
});

/* ── The contradiction ───────────────────────────────────────────────────── */

/* Driven by the resolver's OWN list rather than a copy of it. The six names
   were written out here once, which meant a seventh decomposed variable could
   be added to `config.ts` and collide with a DSN untested. */
for (const variable of DECOMPOSED_VARIABLES) {
  test(`A DSN AND ${variable} TOGETHER IS A STARTUP ERROR NAMING BOTH, not a precedence puzzle`, () => {
    const err = refuses(() => resolveDatabaseConfig({
      DATABASE_ADAPTER: "postgres",
      DATABASE_DSN: "postgres://db.internal/khipu",
      [variable]: "set-to-something",
    }, reads("hunter2")));
    assert.match(err.message, /DATABASE_DSN/, "the error does not name the DSN as one of the two sources");
    assert.match(err.message, new RegExp(variable), `the error does not name ${variable}`);
  });
}

test("a DSN under the sqlite adapter is refused, because it would otherwise be ignored in silence", () => {
  /* The likeliest operator mistake of the lot: a Postgres DSN handed to a
     build whose `DATABASE_ADAPTER` was never set. The default is what keeps
     every existing checkout working, so it cannot become an opt-in — which
     leaves the app running happily on a local file while the operator watches
     an untouched Postgres. */
  const err = refuses(() =>
    resolveDatabaseConfig({ DATABASE_DSN: "postgres://db.internal/khipu" }));
  assert.match(err.message, /DATABASE_ADAPTER/);
  assert.match(err.message, /sqlite/);
});

/* ── The password ────────────────────────────────────────────────────────── */

test("DATABASE_PASSWORD_FILE BEATS DATABASE_PASSWORD, because that is how a secret is injected", () => {
  const config = postgres(resolveDatabaseConfig(
    { ...DECOMPOSED, DATABASE_PASSWORD_FILE: "/run/secrets/db" },
    reads("from-the-file\n"),
  ));
  assert.ok(config.connection.kind === "parts");
  assert.equal(config.connection.password.reveal(), "from-the-file",
    "the environment variable won, or the trailing newline `echo` adds was kept");
});

test("a password file that is not there fails the startup rather than connecting without one", () => {
  const err = refuses(() => resolveDatabaseConfig(
    { ...DECOMPOSED, DATABASE_PASSWORD_FILE: "/run/secrets/db" }, missing));
  assert.match(err.message, /DATABASE_PASSWORD_FILE/);
  assert.match(err.message, /ENOENT/, "the error hides why the read failed");
  assert.ok(!err.message.includes("hunter2"),
    "the error reports the DATABASE_PASSWORD it declined to fall back to");
});

test("and neither does an unreadable one fall back to the variable it was meant to replace", () => {
  /* Distinct from missing on purpose: a Swarm secret mounted for another uid
     is present, non-empty and unopenable, and falling back to
     `DATABASE_PASSWORD` here would connect with a password the operator
     believed they had stopped using. */
  const err = refuses(() => resolveDatabaseConfig(
    { ...DECOMPOSED, DATABASE_PASSWORD_FILE: "/run/secrets/db" }, unreadable));
  assert.match(err.message, /EACCES/);
});

test("an empty password file is refused too, since a mount that has not landed yet reads as one", () => {
  const err = refuses(() => resolveDatabaseConfig(
    { ...DECOMPOSED, DATABASE_PASSWORD_FILE: "/run/secrets/db" }, reads(" \n")));
  assert.match(err.message, /empty/);
});

test("no password at all is allowed, because a private-network Postgres may want none", () => {
  /* `trust` in `pg_hba.conf`, or a `.pgpass` the driver reads for itself. An
     operator who set no password has said so, and inventing an empty-string
     error here would refuse a configuration Postgres accepts. */
  const { DATABASE_PASSWORD: _, ...env } = DECOMPOSED;
  const config = postgres(resolveDatabaseConfig(env, reads("")));
  assert.ok(config.connection.kind === "parts");
  assert.equal(config.connection.password.reveal(), "");
});

test("THE PASSWORD IS NOT IN ANYTHING THIS MODULE HANDS BACK FOR A HUMAN TO READ", () => {
  const config = postgres(resolveDatabaseConfig(
    { ...DECOMPOSED, DATABASE_PASSWORD_FILE: "/run/secrets/db" }, reads("correct-horse-battery")));
  assert.ok(config.connection.kind === "parts");
  const secret = config.connection.password;

  /* The four ways a value reaches a log line without anyone deciding to put it
     there: an interpolated object, `console.log`, a structured logger, and the
     description this module offers for exactly this purpose. */
  for (const [how, rendered] of [
    ["`${config}`", `${config}`],
    ["`${password}`", `${secret}`],
    ["String(password)", String(secret)],
    ["util.inspect(config, { depth: null })", inspect(config, { depth: null })],
    ["JSON.stringify(config)", JSON.stringify(config)],
    ["describeDatabaseConfig(config)", describeDatabaseConfig(config)],
  ] as const) {
    assert.ok(!rendered.includes("correct-horse-battery"), `the password is visible in ${how}: ${rendered}`);
  }

  assert.equal(secret.reveal(), "correct-horse-battery", "reveal() is the one way through, and it is broken");
});

test("nor in the error raised about the configuration the password arrived in", () => {
  /* The one that is easy to get wrong: the both-sources error is about the
     decomposed form, and the obvious way to write it is to print the form.
     A DSN carries its own password inline, so it cannot be echoed either. */
  const err = refuses(() => resolveDatabaseConfig({
    ...DECOMPOSED,
    DATABASE_DSN: "postgres://khipu:dsn-secret@db.internal/khipu",
    DATABASE_PASSWORD_FILE: "/run/secrets/db",
  }, reads("file-secret")));

  const full = `${String(err)}\n${err.stack ?? ""}\n${inspect(err, { depth: null })}`;
  assert.ok(!full.includes("hunter2"), `DATABASE_PASSWORD leaked into the error:\n${full}`);
  assert.ok(!full.includes("file-secret"), `the password file's contents leaked into the error:\n${full}`);
  assert.ok(!full.includes("dsn-secret"), `the DSN's inline password leaked into the error:\n${full}`);
});

test("and the DSN itself is not described either, because a DSN embeds its own password", () => {
  const config = resolveDatabaseConfig({
    DATABASE_ADAPTER: "postgres",
    DATABASE_DSN: "postgres://khipu:dsn-secret@db.internal:5433/khipu",
  });
  const description = describeDatabaseConfig(config);
  assert.ok(!description.includes("dsn-secret"), `describe() printed the DSN verbatim: ${description}`);
  assert.match(description, /postgres/, "the description does not even say which adapter it is");
});

/* ── The startup path ────────────────────────────────────────────────────── */

test("A POSTGRES ADAPTER STARTS AND OPENS NO SQLITE FILE, and there is no query builder to refuse",
  async () => {
  /* Runs last and leaves `@/db` in the module cache configured for Postgres,
     which is why nothing after it may import the database.

     The resolver only earns the word "startup" in the acceptance criteria by
     being on the startup path, so this drives the real module.

     THIS USED TO ASSERT A REFUSAL, AND ITS ABSENCE IS khipu-private#149. `@/db` exported a
     `db` — a SQLite query builder — that `Scope` carried and 275 synchronous
     call sites read, so under Postgres it had to EXIST while being unable to
     answer: a Proxy that threw on every property, carrying `NO_QUERY_BUILDER`
     so `scripts/test-pg.ts` could tell a module waiting for its batch from a
     real cross-adapter disagreement. Every one of those call sites is on the
     repository port now, the connection moved into
     `src/storage/sqlite/client.ts`, and a module that is simply not loaded is a
     better boundary than an object that says no.

     SO WHAT IS ASSERTED IS THE ABSENCE AND THE REFUSAL THAT REPLACED IT. The
     module starts — a Postgres that is down cannot stop it, because `new Pool()`
     opens nothing — it exports no `db`, and the SQLite client refuses to load
     at all under this configuration. The rejected alternative is unchanged and
     is the reason all three matter: falling back to SQLite leaves the operator
     watching an untouched Postgres while the app reads a local file. */
  /* CLEARED FIRST, then set. `npm run test:pg` exports the decomposed form, and
     the resolver refuses a DSN beside it rather than choosing between them —
     deliberately, since "a connection built half from each reaches a host that
     is written down nowhere". So this test has to start from nothing configured,
     exactly as the subprocess tests above do. */
  const inherited = Object.fromEntries(
    Object.keys(process.env)
      .filter((key) => key.startsWith("DATABASE_"))
      .map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(inherited)) delete process.env[key];

  process.env.DATABASE_ADAPTER = "postgres";
  process.env.DATABASE_DSN = "postgres://db.internal/khipu";
  try {
    const module = await import("@/db");
    assert.equal(module.adapter, "postgres");

    /* THE FIELD IS GONE, ASSERTED AS A FIELD. `"db" in module` is the check a
       call site would have depended on, and it is the one that would still pass
       if somebody re-exported a compatibility shim — which is the shape this
       whole ticket exists to make impossible. */
    assert.ok(!("db" in module), "`@/db` exports a query builder again");

    /* AND THE CLIENT REFUSES TO ANSWER, which is what `db` used to refuse
       instead. This is the guard for the case the module graph cannot see: a
       selector bug handing back the SQLite adapter under this configuration
       would otherwise open a local file beside the Postgres nobody is reading.

       IMPORTING IT IS NOT THE FAILURE AND MUST NOT BE. `async-only.test.ts`
       imports BOTH adapters to compare their method surfaces and has to do so
       on whichever adapter is configured, so a module that threw on load would
       take that test with it. The harm is a second database on disk, so the
       check fires where that would happen. Asserted in both directions, because
       "it threw" and "it opened nothing" are different claims and only the pair
       says what this module does. */
    const client = await import("@/storage/sqlite/client");
    assert.throws(
      () => client.db.select,
      (error: Error) => {
        assert.match(error.message, /DATABASE_ADAPTER=postgres/,
          "the refusal does not name the configuration it was queried under");
        assert.match(error.message, /src\/storage\/sqlite/,
          "the refusal does not say which boundary was crossed");
        return true;
      },
      "the SQLite connection answered under DATABASE_ADAPTER=postgres",
    );
  } finally {
    delete process.env.DATABASE_ADAPTER;
    delete process.env.DATABASE_DSN;
    // And put back whatever the harness had exported, so a file after this one
    // still sees the configuration the command was run with.
    for (const [key, value] of Object.entries(inherited)) {
      if (value !== undefined) process.env[key] = value;
    }
  }
});
