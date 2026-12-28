import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { resolveDatabaseConfig } from "@/db/config";
import { applyMigrations, migrationsIn, pgDriver, sqliteDriver } from "@/db/migrate";
import { endPostgresPool, withPostgresClient } from "@/db/pg";
import {
  advanceSequences,
  copyRows,
  copyableTables,
  populatedTargetTables,
  resolveSequences,
  sequencePlans,
  sourceCounts,
  targetTables,
  type ResolvedSequence,
} from "@/db/copy";
import {
  danglingReferences,
  foreignKeyEdges,
  sequenceChecks,
  sequenceProblems,
  targetCounts,
  verificationFailed,
  verifyMigration,
} from "@/db/verify";
import { dropScratch, environment, prepareScratch } from "./_server";

/* ---------------------------------------------------------------------------
   The data migration, run end to end against both real schemas.

       npm run pg:up && npm run test:pg

   WHAT THIS ADDS TO `src/db/__tests__/copy.test.ts`, which already covers the
   copier's decisions. That file reasons about a nine-table fixture and a
   recorder that answers no queries; it can prove the ORDER is topological and
   cannot prove the order is SUFFICIENT. Only a real Postgres enforcing of the
   real foreign keys can say that, and the two are different claims — the sort
   is derived from the SOURCE's `foreign_key_list` while the constraints being
   satisfied belong to the TARGET, so a disagreement between the two schema
   declarations would pass the unit test and fail here.
   `npm run schema:parity` compares the declarations; nothing but this executes
   them together.

   AND SEQUENCES EXIST ONLY HERE. SQLite has none, so `setval`, `nextval`,
   `is_called` and `pg_get_serial_sequence` have no SQLite counterpart to be
   tested against — the unit suite can check the arithmetic that decides what
   to set, and this is the only thing that checks the setting worked.

   THE FIXTURE IS SYNTHETIC AND OBVIOUSLY SO. It is built by the SQLite chain,
   so it has every table and every foreign key the real database has, and
   then a handful of rows are written into four of them. No figure here is
   anybody's money: the amounts are 1 and 2, the names say `fixture`, and the
   real database is never opened. `AGENTS.md` § Data safety, and also the only
   way this can assert an exact row count — a test that read the real database
   would fail the next time somebody imported a statement.

   IT RUNS AGAINST A SCRATCH DATABASE IT CREATES AND DROPS. `postgres.test.ts`
   owns `khipu_live_test`; this owns `khipu_live_data_test`. Two files that
   shared one would race under `--test-concurrency=1` only by luck, and the
   assertions below about an empty target would be the thing that broke.
--------------------------------------------------------------------------- */

/** The database this file creates, drops, and owns entirely. */
const SCRATCH = "khipu_live_data_test";

/** The SQLite source this file builds. Not `KHIPU_DB`, and never the real file. */
const SOURCE = ".tmp/data-migration-source.db";

const skip = await prepareScratch(SCRATCH);
if (skip) console.log(`# data migration tests skipped — ${skip}`);

const scratchConfig = resolveDatabaseConfig(environment(SCRATCH));

/**
 * A source with the real schema and four tables' worth of invented rows.
 *
 * THE CATEGORY ROWS ARE WRITTEN CHILD-FIRST, which is the shape that matters.
 * In the real database 9 `categories` rows have a parent with a higher rowid,
 * so natural order fails the self-referencing foreign key — and the only way
 * to prove the fix is to reproduce the hazard rather than to hope the fixture
 * happens to have it.
 */
async function buildSource() {
  mkdirSync(".tmp", { recursive: true });
  for (const f of [SOURCE, `${SOURCE}-wal`, `${SOURCE}-shm`]) if (existsSync(f)) rmSync(f);

  const db = new Database(SOURCE);
  db.pragma("foreign_keys = ON");
  await applyMigrations(sqliteDriver(db), migrationsIn("migrations/sqlite"));

  db.exec(`
    INSERT INTO users (id) VALUES ('fixture-user');
    INSERT INTO accounts (id, user_id, name) VALUES
      ('fixture-account', 'fixture-user', 'fixture account');

    -- Child first, parent second: the rowid order is the WRONG order.
    INSERT INTO categories (id, user_id, slug, name, bucket) VALUES
      ('fixture-child', 'fixture-user', 'fixture-child', 'fixture child', 'needs');
    INSERT INTO categories (id, user_id, slug, name, bucket) VALUES
      ('fixture-parent', 'fixture-user', 'fixture-parent', 'fixture parent', 'needs');
    UPDATE categories SET parent_id = 'fixture-parent' WHERE id = 'fixture-child';

    INSERT INTO transactions (user_id, account_id, date, amount, description, external_id)
      VALUES ('fixture-user', 'fixture-account', '2026-01-01', 1, 'fixture one', 'fx-1');
    INSERT INTO transactions (user_id, account_id, date, amount, description, external_id)
      VALUES ('fixture-user', 'fixture-account', '2026-01-02', 2, 'fixture two', 'fx-2');
  `);

  /* AND THEN IDS ARE DISCARDED, which is the state the whole sequence design
     is about: three more rows are inserted and deleted, so `sqlite_sequence`
     sits above the highest surviving id exactly as the real database's does.
     A fixture whose sequence equalled `max(id)` would pass a migration that
     advanced to `max(id)`, which is the thing ADR-0004 rejects. */
  db.exec(`
    INSERT INTO transactions (user_id, account_id, date, amount, description, external_id)
      VALUES ('fixture-user', 'fixture-account', '2026-01-03', 1, 'fixture three', 'fx-3'),
             ('fixture-user', 'fixture-account', '2026-01-04', 1, 'fixture four', 'fx-4'),
             ('fixture-user', 'fixture-account', '2026-01-05', 1, 'fixture five', 'fx-5');
    DELETE FROM transactions WHERE external_id IN ('fx-3', 'fx-4', 'fx-5');
  `);

  return db;
}

const source = skip ? undefined : await buildSource();

test.after(async () => {
  source?.close();
  await endPostgresPool();
  for (const f of [SOURCE, `${SOURCE}-wal`, `${SOURCE}-shm`]) if (existsSync(f)) rmSync(f);
  if (!skip) await dropScratch(SCRATCH);
});

/** Apply the Postgres chain to the scratch database. */
async function migrateSchema() {
  await withPostgresClient(
    (client) => applyMigrations(pgDriver(client), migrationsIn("migrations/postgres")),
    scratchConfig,
  );
}

let resolved: ResolvedSequence[] = [];

/* -- The copy --------------------------------------------------------------- */

test("THE SCHEMA'S OWN FOREIGN KEYS ACCEPT THE COPY'S ORDER — all 79 of them, live", { skip }, async () => {
  /* The claim the unit suite cannot make. `copyableTables` derives its order
     from the SOURCE's foreign keys; the constraints that have to be satisfied
     are the TARGET's; and none of the target's is DEFERRABLE, so there is no
     deferral to fall back on if the order is wrong by one table. A single
     misplacement fails this with a `violates foreign key constraint` naming
     the table. */
  await migrateSchema();
  const tables = copyableTables(source!);

  const result = await withPostgresClient(
    (client) => copyRows(source!, client, tables),
    scratchConfig,
  );

  assert.equal(result.tables.length, 53, "every table in the source was copied");
  assert.equal(result.totalRows, 6, "1 user, 1 account, 2 categories, 2 transactions");
});

test("AND THE CHILD CATEGORY LANDED, though its parent has a higher rowid in the source", { skip }, async () => {
  /* `SELECT * FROM categories` in natural order puts `fixture-child` first,
     and Postgres rejects it because `fixture-parent` does not exist yet. The
     row being here is the whole proof that the rows were reordered. */
  const rows = await withPostgresClient(async (client) => {
    const r = await client.query(
      "SELECT id, parent_id FROM categories ORDER BY id",
    );
    return r.rows as { id: string; parent_id: string | null }[];
  }, scratchConfig);

  assert.deepEqual(rows, [
    { id: "fixture-child", parent_id: "fixture-parent" },
    { id: "fixture-parent", parent_id: null },
  ]);
});

test("A BOOLEAN COLUMN ARRIVED AS A REAL BOOLEAN, from SQLite's 0", { skip }, async () => {
  /* SQLite has no boolean type and stores `is_internal` as an integer.
     Postgres declares it `boolean`. Nothing in the copier converts it — the
     server does, because `node-postgres` sends the parameter untyped — and
     this is where that is confirmed against a server rather than reasoned
     about from the driver's source. */
  const rows = await withPostgresClient(async (client) => {
    const r = await client.query("SELECT DISTINCT is_internal FROM transactions");
    return r.rows as { is_internal: unknown }[];
  }, scratchConfig);

  assert.deepEqual(rows, [{ is_internal: false }]);
});

/* -- The sequences ---------------------------------------------------------- */

test("EVERY ONE OF THE 26 SEQUENCES RESOLVES TO A REAL SEQUENCE IN THE TARGET", { skip }, async () => {
  /* `pg_get_serial_sequence` returning null for any of them would mean a
     `serial` in the declaration arrived as a plain `integer` in the chain —
     and nothing else in the repository catches that, because inserts with
     explicit ids (which is all the migration does) work perfectly against a
     column with no default. It fails on the first write the app makes. */
  const plans = sequencePlans(source!);
  assert.equal(plans.length, 26,
    "ADR-0004 counted 25 autoincrement tables, later tables added and #170 dropped some: EXPECTED_SEQUENCES in copy.ts");

  resolved = await withPostgresClient((client) => resolveSequences(client, plans), scratchConfig);

  assert.equal(resolved.length, 26);
  assert.ok(resolved.every((r) => r.sequence.endsWith("_id_seq")), "all named after their column");
});

test("A SEQUENCE IS ADVANCED PAST EVERY DISCARDED ID, not just past the surviving rows", { skip }, async () => {
  /* The fixture kept 2 transactions and issued 5 ids. Advancing to `max(id)`
     would leave the sequence about to hand out 3 — an id this database has
     already used. ADR-0004's whole argument is that a re-import must be
     recognisable rather than merged, which needs ids never to be reused. */
  await withPostgresClient((client) => advanceSequences(client, resolved), scratchConfig);

  const checks = await withPostgresClient(
    (client) => sequenceChecks(client, resolved),
    scratchConfig,
  );
  const transactions = checks.find((c) => c.table === "transactions")!;

  assert.equal(transactions.issued, 5, "sqlite_sequence recorded all five ids");
  assert.equal(transactions.maxLiveId, 2, "and only two rows survive");
  assert.equal(transactions.nextValue, 6, "so the next id clears every id ever issued");
  assert.deepEqual(sequenceProblems(checks), []);
});

test("AND A TABLE THAT NEVER HELD A ROW IS LEFT AT 1 — the 23-versus-25 case, live", { skip }, async () => {
  /* `financing_events` and `tranches` have no `sqlite_sequence` row in the
     real database, and in this fixture 24 of the 25 tables are in that state.
     `setval(seq, 0)` would have been an error; `setval(seq, 1, false)` leaves
     exactly what `CREATE SEQUENCE` left. Asserted through `nextval` rather
     than through `last_value`, because `pg_sequences.last_value` is NULL for
     an uncalled sequence and cannot distinguish "will issue 1" from "will
     issue 2". */
  const tranches = resolved.find((r) => r.table === "tranches")!;
  assert.equal(tranches.issued, undefined, "no sqlite_sequence row for it");

  const granted = await withPostgresClient(async (client) => {
    const r = await client.query("SELECT nextval($1) AS n", [tranches.sequence]);
    return Number((r.rows[0] as { n: string }).n);
  }, scratchConfig);

  assert.equal(granted, 1, "a fresh sequence issues 1, exactly as an untouched one would");
});

test("A WRITE WITH NO EXPLICIT ID SUCCEEDS AND CLEARS EVERY EXISTING ROW", { skip }, async () => {
  /* The acceptance criterion, taken literally for once, because here the
     fixture can satisfy the NOT NULL columns with invented values. This is the
     failure the whole sequence exercise is about: an insert that does not name
     an id takes `nextval` and, if the sequence is behind, collides with a row
     that is already there. */
  const id = await withPostgresClient(async (client) => {
    const r = await client.query(
      `INSERT INTO transactions (user_id, account_id, date, amount, description, external_id)
       VALUES ('fixture-user', 'fixture-account', '2026-02-01', 1, 'fixture write', 'fx-write')
       RETURNING id`,
    );
    return (r.rows[0] as { id: number }).id;
  }, scratchConfig);

  assert.ok(id > 5, `the new row took id ${id}, which is not clear of the 5 ids already issued`);

  // And put the table back, so the row-count comparison below still holds.
  await withPostgresClient(
    (client) => client.query("DELETE FROM transactions WHERE external_id = 'fx-write'"),
    scratchConfig,
  );
});

/* -- The verifier ----------------------------------------------------------- */

test("THE VERIFIER PASSES A GOOD MIGRATION, and says what it compared", { skip }, async () => {
  const tables = copyableTables(source!);

  const report = await withPostgresClient(
    (client) => verifyMigration(source!, client, tables, resolved, { probe: true }),
    scratchConfig,
  );

  assert.equal(report.tablesCompared, 53);
  assert.deepEqual(report.differences, []);
  assert.deepEqual(report.dangling, []);
  assert.deepEqual(report.unchecked, [], "every foreign key was single-column and checkable");
  assert.equal(report.foreignKeysChecked, 79, "and the pass states the scope it actually covered");
  assert.equal(report.probed.length, 26);
  assert.equal(verificationFailed(report), false);
});

test("IT CHECKS ALL 79 FOREIGN KEYS, which is the number the schema declares", { skip }, async () => {
  /* Asserted as a count so that a key silently lost from `migrations/postgres`
     shows up here. `postgres.test.ts` asserts the same 79 from the shape of a
     freshly-built database; this asserts the VERIFIER sees all of them, which
     is a different failure — a verifier that checked 72 would report a clean
     migration on a database with 7 unexamined edges.

     A MIGRATION THAT ADDS A TABLE MOVES BOTH FILES. `link_intents` (khipu-private#310,
     migration 15) moved `postgres.test.ts` to 50 and 75 and left these at 49
     and 74, and nothing said so for a day: CI never runs Postgres (ADR-0004),
     so only `npm run test:pg` can, and it was next run for a dependency bump.
     The App Session tables (migration 46) did it again, 53 and 79. */
  const { edges, unchecked } = await withPostgresClient(
    (client) => foreignKeyEdges(client),
    scratchConfig,
  );

  assert.equal(edges.length, 79);
  assert.deepEqual(unchecked, []);
});

test("AND IT FAILS ON A ROW THAT WENT MISSING", { skip }, async () => {
  /* The reason the script exists. `drizzle-kit push --force` once deleted every
     transaction in the real database, printed "Changes applied" and exited 0;
     the loss was found much later by a UI test that happened to assert a table
     was on screen. A verifier that cannot go red on a missing row is that
     incident with extra steps. */
  await withPostgresClient(
    (client) => client.query("DELETE FROM transactions WHERE external_id = 'fx-1'"),
    scratchConfig,
  );

  const tables = copyableTables(source!);
  const report = await withPostgresClient(
    (client) => verifyMigration(source!, client, tables, resolved),
    scratchConfig,
  );

  assert.equal(verificationFailed(report), true);
  assert.deepEqual(report.differences, [{ table: "transactions", source: 2, target: 1 }]);
});

test("AND ON A REFERENCE THAT POINTS AT NOTHING, which no row count could see", { skip }, async () => {
  /* An orphan is the failure the row counts are blind to: insert a row whose
     parent is absent and every table's count still matches. The foreign keys
     are suppressed here to manufacture one, which is also the demonstration of
     why the copy does NOT run that way — with the constraints live, this row
     could not have been written. */
  await withPostgresClient(async (client) => {
    await client.query("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO transactions (user_id, account_id, date, amount, description, external_id)
       VALUES ('fixture-user', 'no-such-account', '2026-03-01', 1, 'fixture orphan', 'fx-orphan')`,
    );
    await client.query("SET session_replication_role = origin");
  }, scratchConfig);

  const { edges } = await withPostgresClient((client) => foreignKeyEdges(client), scratchConfig);
  const dangling = await withPostgresClient(
    (client) => danglingReferences(client, edges),
    scratchConfig,
  );

  assert.equal(dangling.length, 1);
  assert.equal(dangling[0]!.edge.child, "transactions");
  assert.equal(dangling[0]!.edge.childColumn, "account_id");
  assert.equal(dangling[0]!.rows, 1);
});

/* -- Re-running ------------------------------------------------------------- */

test("A SECOND COPY INTO A POPULATED TARGET IS REFUSED BY EVIDENCE, not by a flag file", { skip }, async () => {
  /* The refusal reads the target rather than remembering that it ran, which is
     what makes it work from a different machine, a different checkout, or a
     year later. And the evidence is trustworthy only because the copy is one
     transaction: a populated table cannot be the wreckage of a half-finished
     run. */
  const tables = copyableTables(source!);

  const populated = await withPostgresClient(
    (client) => populatedTargetTables(client, tables),
    scratchConfig,
  );

  assert.ok(populated.length > 0, "the target is populated, so a second copy must be refused");
  assert.ok(
    populated.some((p) => p.table === "users"),
    "and the refusal can name which tables it found rows in",
  );
});

test("SOURCE AND TARGET COUNTS ARE READ THE SAME WAY, so the comparison is not comparing two conventions", { skip }, async () => {
  /* A real difference this nearly hid: `count(*)` is a bigint and `pg` returns
     it as a STRING, while better-sqlite3 returns a number. Left unconverted,
     every table would compare `"1" !== 1` and the verifier would report all 53
     as mismatched — or, with a loose comparison, would report nothing ever. */
  const tables = ["users", "accounts", "categories"];
  const fromSource = sourceCounts(source!, tables);
  const fromTarget = await withPostgresClient(
    (client) => targetCounts(client, tables),
    scratchConfig,
  );

  for (const table of tables) {
    assert.equal(typeof fromSource.get(table), "number", `${table} from sqlite`);
    assert.equal(typeof fromTarget.get(table), "number", `${table} from postgres`);
  }
  assert.deepEqual([...fromTarget], [...fromSource]);
});

/* -- The repair path, which must be incapable of harm ---------------------- */

test("`--sequences` RAISES A SEQUENCE AND CANNOT LOWER ONE, or the repair destroys the target", { skip }, async () => {
  /* THE BUG THIS PROVES ABSENT WAS REAL AND IT WAS IRREVERSIBLE. `--sequences`
     deliberately skips the populated-target refusal, because the state it
     exists for is a target that already holds the history — a run that died
     between the copy's COMMIT and the setvals. By the time anybody reaches for
     it the app may have been writing for hours, so the live maximum can sit
     ABOVE what SQLite recorded. An absolute `setval` to the recorded value
     then moves every sequence BACKWARDS; `setval` is non-transactional, so
     nothing undoes it; and the next insert the app makes collides on the
     primary key.

     THE ROW WITH THE HIGH ID IS THE APP. Inserting id 500 into a target whose
     source recorded 5 is exactly what a week of post-cutover writes looks
     like to this function, and it is the only way to reproduce the hazard —
     the sequence's own current value is irrelevant, because the floor is
     computed from `max(id)`. */
  await withPostgresClient(async (client) => {
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, date, amount, description, external_id)
       VALUES (500, 'fixture-user', 'fixture-account', '2026-04-01', 1, 'fixture late', 'fx-late')`,
    );
  }, scratchConfig);

  const transactions = resolved.find((r) => r.table === "transactions")!;
  assert.equal(transactions.setTo.value, 5, "the source still only recorded five ids");

  const advances = await withPostgresClient(
    (client) => advanceSequences(client, resolved),
    scratchConfig,
  );
  const advanced = advances.find((a) => a.table === "transactions")!;

  assert.equal(advanced.recorded, 5, "what the source asked for");
  assert.equal(advanced.liveMax, 500, "what the target actually holds");
  assert.equal(advanced.setTo, 500, "the floor won — it did NOT go back to 5");
  assert.equal(advanced.raisedByLiveRows, true, "and it says so, because it means the app wrote");

  /* And the id the next write gets clears the row that is there. Without the
     floor this would have been 6, and the 500 sitting in the table would have
     been re-issued 494 inserts later. */
  const next = await withPostgresClient(async (client) => {
    const r = await client.query("SELECT nextval($1) AS n", [transactions.sequence]);
    return Number((r.rows[0] as { n: string }).n);
  }, scratchConfig);
  assert.equal(next, 501);
});

test("AND IT WILL NOT PULL A SEQUENCE BACK DOWN TO ITS OWN ROWS — the third floor", { skip }, async () => {
  /* THE CASE THE FIRST FIX MISSED, and it is the normal state of this schema
     rather than a corner of it. The floor had two inputs — what SQLite
     recorded, and `max(id)` in the target — and ignored WHERE THE SEQUENCE
     ITSELF ALREADY WAS. So a sequence sitting ahead of its rows was pulled
     back down to `max(id)`.

     "Ahead of its rows" is not an anomaly here. A long-lived database can have issued
     30,000 ids for 10,000 surviving rows, and ADR-0004 picks `sqlite_sequence`
     over `max(id)` precisely so ids stay monotonic across re-imports and
     dedupes. After cutover every rolled-back insert and every dedupe advances
     the Postgres sequence past its rows — so a repair that ignored this would
     hand those ids straight back out. NOTHING WOULD COLLIDE, which is what
     makes it the dangerous shape: no error, no failed check, just ids issued
     twice in the schema whose stated design is that they are not. */
  const transactions = resolved.find((r) => r.table === "transactions")!;

  await withPostgresClient(
    (client) => client.query("SELECT setval($1, 99999, true)", [transactions.sequence]),
    scratchConfig,
  );

  const advances = await withPostgresClient(
    (client) => advanceSequences(client, resolved),
    scratchConfig,
  );
  const advanced = advances.find((a) => a.table === "transactions")!;

  assert.equal(advanced.sequenceWas, 99999, "where the sequence already was");
  assert.ok(advanced.liveMax < 99999, "and its rows are below that, which is the normal state");
  assert.ok(advanced.recorded < 99999, "as is what the source recorded");
  assert.equal(advanced.setTo, 99999, "so it was left exactly where it was");
  assert.equal(advanced.raised, false, "and no setval was issued at all");

  const next = await withPostgresClient(async (client) => {
    const r = await client.query("SELECT nextval($1) AS n", [transactions.sequence]);
    return Number((r.rows[0] as { n: string }).n);
  }, scratchConfig);
  assert.equal(next, 100000, "the next id continues from where it was, not from max(id)");
});

test("AND RUNNING IT TWICE MORE NEVER LOWERS ANYTHING, so the repair is safe to repeat", { skip }, async () => {
  /* Idempotence is what makes it safe to recommend in an error message, which
     `sequenceProblems` now does. A repair somebody has to think about before
     running twice is a repair that gets run once, too late. */
  const first = await withPostgresClient(
    (client) => advanceSequences(client, resolved),
    scratchConfig,
  );
  const second = await withPostgresClient(
    (client) => advanceSequences(client, resolved),
    scratchConfig,
  );

  assert.deepEqual(
    second.map((a) => ({ s: a.sequence, v: a.setTo })),
    first.map((a) => ({ s: a.sequence, v: a.setTo })),
  );
  for (const a of second) {
    assert.ok(a.setTo >= a.recorded, `${a.sequence} fell below the recorded value`);
    assert.ok(a.setTo >= a.liveMax, `${a.sequence} fell below its table's highest id`);
    assert.ok(a.setTo >= a.sequenceWas, `${a.sequence} fell below where it already was`);
    assert.equal(a.raised, false, `${a.sequence} moved on a repeat run, so it is not idempotent`);
  }
});

/* -- Scope: the tables the source does not have ---------------------------- */

test("A TABLE THAT EXISTS ONLY IN THE TARGET IS COMPARED, not silently out of scope", { skip }, async () => {
  /* Keyed on the source's table list, `compareCounts`' target-only branch was
     UNREACHABLE from `verifyMigration` — the doc comment claimed it and a unit
     test asserted it, but nothing in production could get there. Surplus rows
     were caught and surplus tables were not, which is a checker quietly
     narrowing its own scope. */
  await withPostgresClient(async (client) => {
    await client.query('CREATE TABLE "surplus" (id integer PRIMARY KEY)');
    await client.query('INSERT INTO "surplus" (id) VALUES (1), (2)');
  }, scratchConfig);

  const report = await withPostgresClient(
    (client) => verifyMigration(source!, client, copyableTables(source!), resolved),
    scratchConfig,
  );

  assert.ok(
    report.differences.some((d) => d.table === "surplus" && d.source === undefined && d.target === 2),
    `the target-only table was not reported: ${JSON.stringify(report.differences)}`,
  );
  assert.equal(verificationFailed(report), true);

  // And it blocks a copy, which it also used to be invisible to.
  const populated = await withPostgresClient(
    async (client) => populatedTargetTables(client, await targetTables(client)),
    scratchConfig,
  );
  assert.ok(populated.some((p) => p.table === "surplus"));

  await withPostgresClient((client) => client.query('DROP TABLE "surplus"'), scratchConfig);
});

test("AND A TABLE MISSING FROM THE TARGET IS A NAMED DIFFERENCE, not a raw driver error", { skip }, async () => {
  /* `count(*)` on a missing relation raises 42P01; it never returns zero rows,
     which is what the guard originally tested for. So this case used to exit 1
     with `relation "logos" does not exist` from the driver — loud, but the
     wrong diagnosis, and it named nothing an operator could act on.

     `logos` is the table dropped because nothing references it, so the DROP
     needs no CASCADE and takes no other table's rows with it. */
  await withPostgresClient((client) => client.query('DROP TABLE "logos"'), scratchConfig);

  const report = await withPostgresClient(
    (client) => verifyMigration(source!, client, copyableTables(source!), resolved),
    scratchConfig,
  );

  assert.deepEqual(
    report.differences.filter((d) => d.table === "logos"),
    [{ table: "logos", source: 0, target: undefined }],
  );
  assert.equal(verificationFailed(report), true);
});
