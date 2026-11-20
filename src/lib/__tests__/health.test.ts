import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { assessReadiness, expectedSchemaVersion } from "../health";
import { topVersion } from "@/db/migrate";

/* ---------------------------------------------------------------------------
   WHAT READINESS IS FOR, because it decides every case below.

   A deploy that skipped the migration job produces an app that serves every
   page and computes every figure against last release's schema, and nothing on
   screen says so. `schema_migrations` is the only artifact that knows. So the
   question this function answers is not "is the process alive" but "should
   this container be sent traffic", and the honest answer whenever the two
   versions disagree is NO — in either direction.

   EVERY REFUSAL NAMES BOTH NUMBERS. An operator reading `docker service logs`
   or a probe body needs to know whether to run the migration job or roll the
   image back, and "not ready" tells them neither. This is the same rule the
   rest of the app follows for a figure it will not show: the reason names the
   condition, not the absence.
--------------------------------------------------------------------------- */

test("A DATABASE AT THE VERSION THE IMAGE SHIPS IS READY", () => {
  const r = assessReadiness({ expected: 7, applied: { version: 7, dirty: false } });
  assert.equal(r.ready, true);
  assert.equal(r.applied, 7);
  assert.equal(r.expected, 7);
});

test("BEHIND THE CHAIN IS NOT READY, and it says the migration job is what is missing", () => {
  /* The case the whole endpoint exists for. khipu-private#150: "a deploy that skipped the
     job fails loudly rather than quietly serving against an old schema." */
  const r = assessReadiness({ expected: 7, applied: { version: 4, dirty: false } });
  assert.equal(r.ready, false);
  assert.equal(r.applied, 4);
  assert.match(r.reason, /\b4\b/, "the reason must name the applied version");
  assert.match(r.reason, /\b7\b/, "the reason must name the version the image ships");
  assert.match(r.reason, /migration/i, "it must say what to run");
});

test("AHEAD OF THE CHAIN IS ALSO NOT READY, because that is a rollback and not a success", () => {
  /* THE EASY CASE TO GET WRONG, and `applied >= expected` is how. The image is
     OLDER than the database: somebody rolled back the app without reversing
     the schema. The old code does not know about the new columns, which is not
     obviously harmful until a migration renamed something and every read of it
     is now silently reading the wrong thing. It is a different fix from the
     behind case — roll forward, not migrate — so it is a different sentence. */
  const r = assessReadiness({ expected: 4, applied: { version: 7, dirty: false } });
  assert.equal(r.ready, false);
  assert.match(r.reason, /\b7\b/);
  assert.match(r.reason, /\b4\b/);
  assert.match(r.reason, /ahead|newer|roll/i, "it must not read as 'behind'");
});

test("A DIRTY DATABASE IS NOT READY EVEN AT THE RIGHT VERSION", () => {
  /* A migration that started and did not finish. The version alone reads as
     fully applied while the schema is whatever that file got half way through
     doing, which is why `migrate.ts` keeps the flag outside the DDL
     transaction in the first place. */
  const r = assessReadiness({ expected: 7, applied: { version: 7, dirty: true } });
  assert.equal(r.ready, false);
  assert.match(r.reason, /dirty/i);
  assert.match(r.reason, /\b7\b/);
});

test("A DATABASE NOTHING HAS MIGRATED IS NOT READY, and is not version zero", () => {
  /* golang-migrate writes NO ROW for its nil version, so `applied` is absent
     rather than 0 — and reporting 0 would invent a version no migration in the
     chain has. A fresh volume and a skipped job are the same state here. */
  const r = assessReadiness({ expected: 7, applied: undefined });
  assert.equal(r.ready, false);
  assert.equal(r.applied, null);
  assert.match(r.reason, /\b7\b/);
  assert.doesNotMatch(r.reason, /version 0\b/, "0 is not a version this chain has");
});

test("AN UNKNOWN EXPECTED VERSION IS NOT READY, rather than trivially ready", () => {
  /* THE FAIL-OPEN THIS FUNCTION REFUSES. The expected version is baked in at
     build time, so `null` means the build did not stamp it — and a comparison
     with nothing to compare against must not resolve to "fine". That is the
     whole failure mode of this endpoint: a readiness probe that cannot fail is
     indistinguishable from one that is passing, and it would mark a container
     ready under exactly the conditions it exists to catch. */
  const r = assessReadiness({ expected: null, applied: { version: 7, dirty: false } });
  assert.equal(r.ready, false);
  assert.match(r.reason, /build|stamp|expected/i);
});

/* -- The two halves of the comparison ------------------------------------- */

test("THE TWO CHAINS AGREE ON THEIR HIGHEST VERSION, or the stamp describes one of them", () => {
  /* `next.config.ts` stamps the POSTGRES chain's top into the build, and
     `/ready` compares it against whichever adapter is running. That is only
     honest while the two chains advance together, which `migrations:generate`
     produces and `migrations:generated` checks — neither of which would notice
     a hand-written Postgres migration with no SQLite counterpart, because both
     compare the chain against the SCHEMAS rather than against each other.

     THIS IS THE CHEAP HALF OF THAT AND IT LIVES IN THE SUITE, not in the build.
     A build that fails over a test's business is a build nobody can debug, and
     the failure here names the real consequence: a development database on
     SQLite would report itself behind or ahead for a reason that is about the
     files rather than about the database. */
  assert.equal(
    topVersion("migrations/postgres"), topVersion("migrations/sqlite"),
    "the Postgres and SQLite chains no longer end at the same version, so the "
    + "KHIPU_SCHEMA_VERSION next.config.ts stamps from the Postgres chain does not "
    + "describe a SQLite database at the top of its own chain",
  );
});

test("AN UNSET STAMP READS AS NULL AND NOT AS ZERO", () => {
  /* Zero is a version `assessReadiness` would happily compare against, and
     every real database is ahead of it — so a lost stamp would report "rolled
     back" on a perfectly current database. `null` routes to the refusal that
     names the build instead. */
  const before = process.env.KHIPU_SCHEMA_VERSION;
  try {
    delete process.env.KHIPU_SCHEMA_VERSION;
    assert.equal(expectedSchemaVersion(), null);

    process.env.KHIPU_SCHEMA_VERSION = "";
    assert.equal(expectedSchemaVersion(), null, "an empty string is not a version");

    process.env.KHIPU_SCHEMA_VERSION = "not-a-number";
    assert.equal(expectedSchemaVersion(), null, "a non-integer is not a version");

    process.env.KHIPU_SCHEMA_VERSION = "7";
    assert.equal(expectedSchemaVersion(), 7);
  } finally {
    if (before === undefined) delete process.env.KHIPU_SCHEMA_VERSION;
    else process.env.KHIPU_SCHEMA_VERSION = before;
  }
});

/* -- The probe contract, which the unit suite is the only thing that sees ---

   NONE OF THIS CAN BE CHECKED BY THE IMAGE, and that is why it is here. The
   image is built by `Dockerfile` and CI does not build it; the Playwright suite
   runs against `next start` and never sees a probe. So every property below is
   read out of the SOURCE, which is the same argument `frame.test.ts` makes for
   greping imports rather than building to find out.
--------------------------------------------------------------------------- */

test("`/live` DOES NOT TOUCH THE DATABASE, and this is the guard against improving it", () => {
  /* THE EDIT THIS EXISTS TO CATCH IS A REASONABLE-LOOKING ONE. "A liveness
     probe that does not check the database is not really checking anything" is
     the sentence, and adding one line to `/live` turns a Postgres outage into
     an endless restart loop across every replica — which repairs nothing,
     because the database is what is down, and drops whatever sync was in
     flight, because `src/lib/jobs.ts` runs them as promises in a long-lived
     process.

     Nothing else would notice. The route still answers, the suite still passes,
     and the behaviour only appears during an outage — the one moment nobody is
     reading a diff. */
  const source = readFileSync("src/app/live/route.ts", "utf8")
    /* Comments blanked: this route's own block comment explains at length why
       it must not reach `@/db`, and naming the module is how it does that.
       `adapter-boundaries.test.ts` blanks them for exactly this reason. */
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  for (const forbidden of ["@/db", "@/lib/health", "@/storage", "scope", "schemaVersion"]) {
    assert.ok(
      !source.includes(forbidden),
      `src/app/live/route.ts references ${forbidden}. Liveness decides whether the `
      + "container is KILLED, so it must not depend on the database: an outage would "
      + "restart every replica in a loop that cannot fix it. The database question is "
      + "/ready. See docs/self-hosting/deploy.md.",
    );
  }
});

test("BOTH PROBES ARE EXEMPT FROM THE LOGIN REDIRECT, or they report on Auth0", () => {
  /* A probe carries no session, and everything in `proxy.ts` redirects a
     session-less request to `/login`. A client that does not follow
     redirects marks the container down for ever; one that DOES follow it gets a
     200 from a login page, rendered happily by an app whose database is
     unreachable. The second is far worse, because it reports healthy under
     exactly the conditions `/ready` exists to catch — and it is the default
     behaviour of curl with `-L` and of most probe implementations. */
  const proxy = readFileSync("src/proxy.ts", "utf8");
  const probes = proxy.match(/const PROBES = new Set\(\[([^\]]*)\]\)/);
  assert.ok(probes, "src/proxy.ts no longer declares a PROBES set");

  for (const path of ["/live", "/ready"]) {
    assert.ok(
      probes[1]!.includes(`"${path}"`),
      `${path} is not exempted from the login redirect in src/proxy.ts, so it answers `
      + "with a 307 to /login instead of its own status",
    );
  }

  /* The exemption must come BEFORE the auth work, or it is not an exemption.
     An early return placed after `auth0.middleware(request)` would still redirect. */
  assert.ok(
    proxy.indexOf("PROBES.has") < proxy.indexOf("auth0.middleware"),
    "the PROBES check must precede auth0.middleware, or the probes are still "
    + "redirected by the time it runs",
  );
});

test("THE BUILD STAMPS THE VERSION AND EXCLUDES THE DRIVER, which is what the image rests on", () => {
  /* Three lines in `next.config.ts` that the image cannot be correct without,
     none of which any other test reaches: CI does not build the image, and a
     standalone build is not something `test:unit` can afford.

     THE DRIVER EXCLUSION IS THE ONE THAT WAS WRONG FIRST. khipu-private#149 moved
     `better-sqlite3` to devDependencies so a production install omits it, and
     that does nothing here: a standalone build needs dev dependencies to build
     at all, the tracer follows the dynamic `import()` in `src/storage/index.ts`
     that `adapter-boundaries.test.ts` deliberately does not, and
     `serverExternalPackages` then guarantees it is copied as a real package.
     Measured: `.next/standalone/node_modules/better-sqlite3` with a native
     `prebuilds/*.node` inside it, in a distroless image that is supposed to
     contain no SQLite driver. */
  const config = readFileSync("next.config.ts", "utf8");

  assert.match(
    config, /output:\s*"standalone"/,
    "next.config.ts no longer sets output: standalone, which the Dockerfile copies",
  );
  assert.match(
    config, /env:\s*\{\s*KHIPU_SCHEMA_VERSION/,
    "next.config.ts no longer stamps KHIPU_SCHEMA_VERSION, so /ready has nothing to "
    + "compare the database against and refuses for every deploy",
  );
  assert.match(
    config, /outputFileTracingExcludes[\s\S]{0,200}better-sqlite3/,
    "next.config.ts no longer excludes better-sqlite3 from the traced output, so the "
    + "distroless image carries a native SQLite driver again",
  );
});

test("AN UNREACHABLE DATABASE IS NOT READY, and says so as itself", () => {
  /* Distinct from "behind": there is no number to compare. The operator's next
     move is to look at the database, not at the migration job. */
  const r = assessReadiness({ expected: 7, unreachable: true });
  assert.equal(r.ready, false);
  assert.equal(r.applied, null);
  assert.match(r.reason, /could not be reached/i);
  assert.match(r.reason, /\b7\b/);
  assert.doesNotMatch(r.reason, /migration job/i, "this is not a skipped-job diagnosis");
});

test("AND IT CARRIES NO HOST, PORT, DATABASE NAME OR USER, because nothing gates this", () => {
  /* THIS WAS WRONG FIRST AND THE ENDPOINT PUBLISHED THE TOPOLOGY. The first
     version passed the driver's own error into the reason, which is how
     `postgres at host:port/name as user could not be reached: ECONNREFUSED`
     — with all four filled in — ended up in the body of a route that
     `src/proxy.ts` deliberately exempts from the login redirect. (Written with
     placeholders on purpose: AGENTS.md § Data safety bars infrastructure
     detail from source comments, and a made-up address still teaches a reader
     to paste a real one here.)

     `src/app/internal/db/route.ts` had already drawn this line for the sibling
     endpoint — "an adapter name, a small integer and a boolean are not worth
     gating; a hostname would be, so it is not here" — and a probe that has to
     answer without a session is the last place to relax it. The detail is not
     lost: `checkReadiness` logs it server-side, where the operator reading
     `docker service logs` is the one who gets it.

     ASSERTED OVER THE SHAPES RATHER THAN OVER ONE STRING, so a future edit
     that reintroduces any of them fails whichever it reaches for. */
  const r = assessReadiness({ expected: 7, unreachable: true });
  for (const leak of [/\d+\.\d+\.\d+\.\d+/, /:\d{4,5}\b/, /\bas \w+\b/, /ECONNREFUSED/i]) {
    assert.doesNotMatch(r.reason, leak, `the readiness body must not carry ${leak}`);
  }
});
