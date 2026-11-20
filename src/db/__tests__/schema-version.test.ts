import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter, schemaVersion } from "@/db";
// The client comes from the ADAPTER, which is where khipu-private#149 put it. This file is
// declared sqlite-only below, so naming the SQLite adapter directly is the
// honest import rather than a leak: the thing under test IS the SQLite half.
// Kept as line comments on purpose: a block comment here would become the
// file's FIRST one, and `declaredSqliteOnly` reads the sqlite-only declaration
// out of exactly that one — so this note would silently take the header's place
// and the file would stop being recognised as declared.
import { db } from "@/storage/sqlite/client";
import { GET } from "@/app/internal/db/route";
import { migrationsIn } from "@/db/migrate";

/* ---------------------------------------------------------------------------
   "The app reports the applied schema version it sees", on the SQLite side.

   THE BEHAVIOUR EXISTED AND NOTHING WOULD HAVE GONE RED IF IT WERE DELETED.
   The live tests call `postgresSchemaVersion` directly, which proves the
   driver reads the table but not that the APP reports anything — the route
   and `schemaVersion()` had no coverage at all, on either adapter. A criterion
   whose only evidence is a `curl` somebody ran once is a criterion that
   regresses silently.

   THE NUMBER IS DERIVED FROM THE CHAIN, NOT WRITTEN DOWN. `npm run test:unit`
   builds its database by applying `migrations/sqlite` (see
   `scripts/test-db.ts`), so the version this reports is whatever the top of
   that chain is. Asserting `1` would turn the next migration added to the
   repository into a failure in a file that has nothing to do with it.

   AND IT IS ASKED OF THE DATABASE RATHER THAN OF THE FILES, which is the whole
   point of the endpoint: reading the highest version in `migrations/` reports
   what the image SHIPS and cannot be wrong, while `schema_migrations` reports
   what somebody actually applied — the number that differs when a deploy
   skipped the migration job. The two agree here because the suite applies the
   chain itself, and that agreement is what is being checked.

   The Postgres side of the same two entry points is in
   `src/db/__live__/postgres.test.ts`, because it needs a server.

   SO THIS FILE IS DECLARED SQLITE-ONLY AND `npm run test:pg` DOES NOT RUN IT.
   The declaration below is that command's exemption mechanism, and this is what
   it is for: the assertions here name `sqlite` and read `migrations/sqlite`
   deliberately, so running them against Postgres produces a mismatch that is
   correct behaviour reported as a cross-adapter disagreement. A false alarm in
   the one command that exists to raise real ones is how that command stops
   being trusted. `scripts/pg-classify.ts` carries the argument, and
   `pg-classify.test.ts` asserts that the set of files carrying this marker is
   small and that each one names where its Postgres half lives.

   test-pg: sqlite-only because every assertion here names the sqlite adapter and
   the sqlite chain on purpose; the Postgres half of both entry points is covered
   against a real server in src/db/__live__/postgres.test.ts
--------------------------------------------------------------------------- */

const top = () => migrationsIn("migrations/sqlite").at(-1)!.version;

test("THE APP REPORTS THE VERSION ITS DATABASE IS AT, read from schema_migrations", async () => {
  const at = await schemaVersion();

  assert.deepEqual(at, { version: top(), dirty: false });
});

test("and the route reports the same thing as JSON, which is what an operator reads", async () => {
  const response = await GET();
  const body = await response.json() as {
    adapter: string;
    schemaVersion: number | null;
    dirty: boolean;
  };

  assert.deepEqual(body, { adapter: "sqlite", schemaVersion: top(), dirty: false });
  assert.equal(body.adapter, adapter, "the route disagrees with the adapter actually in use");
});

test("the route is never cached, because the applied version is a fact about right now", async () => {
  /* A status endpoint served from a cache is worse than no status endpoint:
     it reports the schema of whenever the response was built, which is exactly
     the moment somebody is trying to find out whether a migration ran. */
  const response = await GET();

  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("a database nothing has migrated reports null rather than version 0", async () => {
  /* golang-migrate writes NO ROW for its nil version, so "nothing applied" and
     "version 0 is applied" have to stay distinguishable — this chain starts at
     1, so a 0 would name a migration that does not exist. Driven through the
     real reader against a throwaway table rather than through a stub, because
     the mapping from "no row" to `null` is the thing being checked. */
  const sqlite = db.$client;
  const saved = sqlite.prepare("SELECT version, dirty FROM schema_migrations").get() as
    { version: number; dirty: number } | undefined;
  sqlite.exec("DELETE FROM schema_migrations");
  try {
    assert.equal(await schemaVersion(), undefined);

    const body = await (await GET()).json() as { schemaVersion: number | null; dirty: boolean };
    assert.deepEqual(body.schemaVersion, null);
    assert.equal(body.dirty, false);
  } finally {
    // Put the suite's database back, or every test file after this one reads a
    // store that claims nothing has been applied to it.
    if (saved) {
      sqlite.prepare("INSERT INTO schema_migrations (version, dirty) VALUES (?, ?)")
        .run(saved.version, saved.dirty);
    }
  }
});
