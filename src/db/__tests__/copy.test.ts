import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { PgConnection } from "@/db/migrate";
import { applyMigrations, migrationsIn, sqliteDriver } from "@/db/migrate";
import {
  EXPECTED_SEQUENCES,
  NEVER_COPIED,
  batchRows,
  copyRows,
  copyableTables,
  identifier,
  orderByParent,
  populatedTargetTables,
  selfReference,
  reportableError,
  sequencePlans,
  sourceCounts,
} from "@/db/copy";

/* ---------------------------------------------------------------------------
   The copier's decisions, made against a synthetic SQLite and no Postgres.

   WHY A SYNTHETIC SOURCE RATHER THAN THE REAL DATABASE. The real one is a
   financial history: it cannot be a fixture, its contents may not appear in a
   test, and a test asserting anything about its shape fails the next time it
   is imported into. What the copier actually has to get right is structural —
   which order tables go in, which sequences exist, what the INSERT looks like
   — and a nine-table source built here exercises every one of those branches
   including the ones the real database happens not to have.

   WHY A RECORDER RATHER THAN A POSTGRES. `PgConnection` is the seam
   `src/db/migrate.ts` already established for exactly this: one thing that
   answers queries, so a recorder satisfies it and the unit suite needs no
   daemon. The behavioural half — that the rows actually land and the
   sequences actually move — is in `src/db/__live__/data-migration.test.ts`,
   which skips when there is no server.
--------------------------------------------------------------------------- */

/** A connection that records SQL and answers with rows keyed by a substring. */
function recorder(answers: Record<string, unknown[]> = {}) {
  const sql: string[] = [];
  const values: (unknown[] | undefined)[] = [];
  const connection: PgConnection = {
    async query(text, params) {
      sql.push(text);
      values.push(params);
      const key = Object.keys(answers).find((k) => text.includes(k));
      return { rows: key ? answers[key]! : [] };
    },
  };
  return { connection, sql, values };
}

/**
 * A source shaped like the real schema's awkward corners, and nothing else.
 *
 *   users                 no dependencies, everything hangs off it
 *   categories            TEXT id, and a self-reference — the one table whose
 *                         ROWS have to be ordered, not just its table
 *   accounts              TEXT id
 *   subscriptions         autoincrement, and referenced BY transactions, so a
 *                         naive alphabetical order would insert it too late
 *   transactions          autoincrement, references three of the above
 *   transaction_splits    autoincrement, references transactions
 *   issued_then_emptied   autoincrement, rows inserted and all deleted, so
 *                         `sqlite_sequence` is ahead of an empty table
 *   never_written         autoincrement, never held a row, so it has NO
 *                         `sqlite_sequence` entry at all
 *   zero_sequence         autoincrement whose `sqlite_sequence` value is 0
 *   schema_migrations     the applier's own bookkeeping, never copied
 */
function source() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (id text PRIMARY KEY NOT NULL, name text NOT NULL);
    CREATE TABLE categories (
      id text PRIMARY KEY NOT NULL,
      user_id text NOT NULL REFERENCES users(id),
      parent_id text REFERENCES categories(id)
    );
    CREATE TABLE accounts (
      id text PRIMARY KEY NOT NULL,
      user_id text NOT NULL REFERENCES users(id)
    );
    CREATE TABLE subscriptions (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      user_id text NOT NULL REFERENCES users(id),
      cancel_at_term_only integer DEFAULT false NOT NULL
    );
    CREATE TABLE transactions (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      user_id text NOT NULL REFERENCES users(id),
      account_id text NOT NULL REFERENCES accounts(id),
      category_id text REFERENCES categories(id),
      subscription_id integer REFERENCES subscriptions(id),
      amount real NOT NULL,
      is_internal integer DEFAULT false NOT NULL
    );
    CREATE TABLE transaction_splits (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      transaction_id integer NOT NULL REFERENCES transactions(id)
    );
    CREATE TABLE issued_then_emptied (id integer PRIMARY KEY AUTOINCREMENT NOT NULL);
    CREATE TABLE never_written (id integer PRIMARY KEY AUTOINCREMENT NOT NULL);
    CREATE TABLE zero_sequence (id integer PRIMARY KEY AUTOINCREMENT NOT NULL);
    CREATE TABLE schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty boolean NOT NULL);
    CREATE VIEW everything AS SELECT id, amount FROM transactions;
  `);
  return db;
}

/** The same source with rows in it, including a child category before its parent. */
function populated() {
  const db = source();
  db.exec(`
    INSERT INTO users (id, name) VALUES ('u1', 'owner');
    INSERT INTO accounts (id, user_id) VALUES ('a1', 'u1');
    -- The child is written FIRST, so rowid order puts it before its parent.
    INSERT INTO categories (id, user_id, parent_id) VALUES ('child', 'u1', NULL);
    INSERT INTO categories (id, user_id, parent_id) VALUES ('parent', 'u1', NULL);
    UPDATE categories SET parent_id = 'parent' WHERE id = 'child';
    INSERT INTO subscriptions (user_id) VALUES ('u1');
    INSERT INTO transactions (user_id, account_id, category_id, subscription_id, amount, is_internal)
      VALUES ('u1', 'a1', 'child', 1, 1.5, 1);
    INSERT INTO transaction_splits (transaction_id) VALUES (1);
    INSERT INTO issued_then_emptied (id) VALUES (1), (2), (3);
    DELETE FROM issued_then_emptied;
  `);
  // `sqlite_sequence` cannot be written through the public API in a way that
  // leaves a 0, and the real database has one — so it is forced here.
  db.exec("INSERT INTO sqlite_sequence (name, seq) VALUES ('zero_sequence', 0)");
  return db;
}

/* ── Which tables, and in which order ─────────────────────────────────────── */

test("A VIEW IS NOT COPIED, and neither is the applier's own bookkeeping table", () => {
  const db = source();
  const tables = copyableTables(db);

  assert.ok(!tables.includes("everything"), "a view has no rows of its own to copy");
  assert.ok(!tables.includes("schema_migrations"), "the target's migration state is not the source's");
  assert.deepEqual(NEVER_COPIED, ["schema_migrations"]);
  db.close();
});

test("EVERY TABLE COMES AFTER THE ONES IT REFERENCES, which alphabetical order does not give", () => {
  /* `subscriptions` sorts after `transactions` alphabetically and must be
     inserted BEFORE it, because `transactions.subscription_id` is a foreign
     key and none of the 67 in the real schema is DEFERRABLE — so insertion
     order is the only thing that can satisfy them. Checked as a property over
     every edge rather than as one expected list, because the list would have
     to be rewritten every time a table is added and would stop meaning
     anything the first time somebody pasted the actual output into it. */
  const db = source();
  const order = copyableTables(db);
  const position = new Map(order.map((t, i) => [t, i]));

  const edges = db.prepare(`
    SELECT m.name AS child, f."table" AS parent
    FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table'
  `).all() as { child: string; parent: string }[];

  assert.ok(edges.length > 0, "the fixture has foreign keys to order by");
  for (const { child, parent } of edges) {
    if (child === parent) continue; // a self-reference orders ROWS, not tables
    assert.ok(
      position.get(parent)! < position.get(child)!,
      `${child} is inserted before ${parent}, which it references`,
    );
  }
  db.close();
});

test("A CYCLE BETWEEN TABLES IS REPORTED RATHER THAN SILENTLY DROPPED", () => {
  /* There is no cycle in the real schema today. If one is ever added, the
     honest outcome is a script that refuses and names the tables — not one
     that emits 40 of 42 and reports success, which is what a topological sort
     that stops when it stops naturally would do. */
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE a (id integer PRIMARY KEY, b_id integer REFERENCES b(id));
    CREATE TABLE b (id integer PRIMARY KEY, a_id integer REFERENCES a(id));
  `);

  assert.throws(() => copyableTables(db), /cycle/i);
  db.close();
});

/* ── The self-reference, which is about rows and not tables ──────────────── */

test("`categories` FINDS ITS OWN SELF-REFERENCE, and a table without one finds nothing", () => {
  const db = source();

  assert.deepEqual(selfReference(db, "categories"), { id: "id", parent: "parent_id" });
  assert.equal(selfReference(db, "transactions"), undefined);
  db.close();
});

test("A PARENT ROW IS INSERTED BEFORE ITS CHILD even when the child was written first", () => {
  /* In the real database 9 `categories` rows have a parent with a HIGHER
     rowid, so `SELECT * FROM categories` in natural order fails the
     self-referencing foreign key on the 1st of those 9. That is a
     mid-migration abort on the real data, and nothing about the schema
     declaration hints at it. */
  const rows: unknown[][] = [
    ["child", "u1", "parent"],
    ["parent", "u1", null],
    ["orphan", "u1", null],
  ];

  const ordered = orderByParent(rows, 0, 2) as string[][];

  assert.deepEqual(ordered.map((r) => r[0]), ["parent", "orphan", "child"]);
});

test("AND THE ROWS ARE ALL STILL THERE — ordering may not drop or duplicate one", () => {
  const rows: unknown[][] = [
    ["d", "c"], ["c", "b"], ["b", "a"], ["a", null], ["loose", null],
  ];

  const ordered = orderByParent(rows, 0, 1) as string[][];

  assert.equal(ordered.length, rows.length);
  assert.deepEqual([...ordered.map((r) => r[0])].sort(), ["a", "b", "c", "d", "loose"]);
  // And a four-deep chain came out in depth order.
  assert.deepEqual(ordered.map((r) => r[0]).filter((id) => id !== "loose"), ["a", "b", "c", "d"]);
});

test("A ROW WHOSE PARENT IS ABSENT IS STILL EMITTED, because refusing it would lose data", () => {
  /* A dangling parent id is a foreign key Postgres will reject, and it must
     reject it — that is the check earning its keep. What this must not do is
     silently drop the row and let the row-count comparison be the only thing
     that notices, because a count difference reported at the end is a much
     worse diagnostic than the constraint violation naming the column. */
  const rows: unknown[][] = [["orphan", "missing-parent"], ["fine", null]];

  const ordered = orderByParent(rows, 0, 1) as string[][];

  assert.equal(ordered.length, 2);
  assert.deepEqual([...ordered.map((r) => r[0])].sort(), ["fine", "orphan"]);
});

test("A CYCLE AMONG ROWS IS REPORTED, not left out of the copy", () => {
  const rows: unknown[][] = [["x", "y"], ["y", "x"]];

  assert.throws(() => orderByParent(rows, 0, 1), /cycle/i);
});

/* ── The sequences ────────────────────────────────────────────────────────── */

test("EVERY AUTOINCREMENT TABLE GETS A PLAN, including the ones `sqlite_sequence` has never heard of", () => {
  /* THE 23-VERSUS-25 DISCREPANCY, which is the whole reason this is derived
     from the SCHEMA and then joined to `sqlite_sequence`, rather than read
     out of `sqlite_sequence` directly. SQLite writes a row there on a table's
     FIRST INSERT, so a table that has never held one has no row — and in the
     real database two of the 25 are in exactly that state. Reading the
     sequence table would have produced 23 plans and left two sequences
     untouched with nothing recording that a decision had been made. */
  const db = populated();
  const plans = sequencePlans(db);

  assert.deepEqual(plans.map((p) => p.table), [
    "issued_then_emptied", "never_written", "subscriptions",
    "transaction_splits", "transactions", "zero_sequence",
  ], "one per AUTOINCREMENT table, and text-id tables are not among them");
  assert.ok(plans.every((p) => p.column === "id"));
  db.close();
});

test("A SEQUENCE IS ADVANCED TO WHAT SQLITE ISSUED, not to the highest row still present", () => {
  /* `issued_then_emptied` held three rows and holds none. `max(id)` is NULL;
     `sqlite_sequence` still says 3. Advancing to `max(id)` would hand the
     next insert id 1, which is an id this database has already issued — and
     the schema's stated design is that ids are never reused, so that a
     re-import can be recognised rather than merged. */
  const db = populated();
  const byTable = new Map(sequencePlans(db).map((p) => [p.table, p]));

  assert.equal(byTable.get("issued_then_emptied")!.issued, 3);
  assert.deepEqual(byTable.get("issued_then_emptied")!.setTo, { value: 3, isCalled: true });
  db.close();
});

test("A TABLE THAT NEVER HELD A ROW IS LEFT AT THE SEQUENCE'S OWN START", () => {
  /* `{ value: 1, isCalled: false }` is not a guess at what Postgres would
     have done — it is literally the state `CREATE SEQUENCE` leaves behind, so
     the call is a no-op against a fresh target and a REPAIR against one where
     a half-finished run had already moved it. Asserted as the pair rather than
     as `setval(..., 0)`, which Postgres rejects outright: a sequence's domain
     starts at 1, so "nothing has been issued" has to be said with `is_called`
     and cannot be said with the value. */
  const db = populated();
  const byTable = new Map(sequencePlans(db).map((p) => [p.table, p]));

  const fresh = byTable.get("never_written")!;
  assert.equal(fresh.issued, undefined, "sqlite_sequence has no row for it");
  assert.deepEqual(fresh.setTo, { value: 1, isCalled: false });
  db.close();
});

test("AND A RECORDED ZERO MEANS THE SAME THING AS NO RECORD AT ALL", () => {
  /* The real database has one of these. `setval(seq, 0)` is an error —
     "value 0 is out of bounds for sequence ... (1..2147483647)" — so a script
     that passed the recorded value straight through would die on the 24th of
     25 sequences, after the rows had already been committed. */
  const db = populated();
  const byTable = new Map(sequencePlans(db).map((p) => [p.table, p]));

  assert.equal(byTable.get("zero_sequence")!.issued, 0);
  assert.deepEqual(byTable.get("zero_sequence")!.setTo, { value: 1, isCalled: false });
  db.close();
});

/* ── The INSERT itself ────────────────────────────────────────────────────── */

test("ROWS GO IN AS PARAMETERS AND NEVER AS INTERPOLATED SQL", () => {
  /* A value from the source reaching the target as SQL text would be both an
     injection and a silent corruption — a description containing an
     apostrophe is ordinary in a bank export. So the only things interpolated
     are identifiers, and `identifier` is what proves they are identifiers. */
  const db = populated();
  const { connection, sql, values } = recorder();

  return copyRows(db, connection, ["users"]).then(() => {
    const insert = sql.find((s) => s.startsWith("INSERT"))!;
    assert.match(insert, /^INSERT INTO "users" \("id", "name"\) VALUES \(\$1, \$2\)$/);
    assert.deepEqual(values[sql.indexOf(insert)], ["u1", "owner"]);
    db.close();
  });
});

test("A BOOLEAN COLUMN IS HANDED SQLITE'S 0 OR 1 UNTOUCHED, because the server infers the type", () => {
  /* Measured against Postgres 18 rather than assumed: `node-postgres` sends a
     parameter as text with an UNSPECIFIED type oid, so the server parses it in
     the column's own type — and boolean input accepts "0" and "1". Integer 1
     for `is_internal` therefore lands as `true`.

     THE REJECTED ALTERNATIVE IS A TYPE MAP, and it is worth naming because it
     is the obvious design: read `information_schema.columns`, find the 12
     boolean columns, coerce those. It is a second declaration of the schema's
     types that has to be kept in step with two others, to do work the server
     already does correctly. */
  const db = populated();
  const { connection, sql, values } = recorder();

  return copyRows(db, connection, ["transactions"]).then(() => {
    const at = sql.findIndex((s) => s.startsWith("INSERT"));
    // `is_internal` is the last column of the fixture's `transactions`.
    assert.equal(values[at]!.at(-1), 1, "passed through as SQLite stored it");
    db.close();
  });
});

test("THE WHOLE COPY IS ONE TRANSACTION, so a failure leaves an EMPTY target rather than half a history", () => {
  /* This is what makes the re-run refusal trustworthy. If a copy could abort
     half way, "the target has rows in it" would no longer mean "the migration
     already ran" — it would mean "the migration ran, or did not, and nobody
     can tell which", and the operator's only safe move would be to drop the
     database. */
  const db = populated();
  const { connection, sql } = recorder();

  return copyRows(db, connection, ["users", "accounts"]).then(() => {
    assert.equal(sql[0], "BEGIN");
    assert.equal(sql.at(-1), "COMMIT");
    assert.equal(sql.filter((s) => s === "BEGIN").length, 1, "one transaction, not one per table");
    db.close();
  });
});

test("AND A FAILED STATEMENT ROLLS BACK", async () => {
  const db = populated();
  const sql: string[] = [];
  const connection: PgConnection = {
    async query(text) {
      sql.push(text);
      if (text.startsWith("INSERT")) throw new Error("null value in column violates not-null constraint");
      return { rows: [] };
    },
  };

  await assert.rejects(() => copyRows(db, connection, ["users"]), /not-null/);
  assert.ok(sql.includes("ROLLBACK"), "the connection is left usable and the rows are not there");
  db.close();
});

test("AN EMPTY TABLE ISSUES NO INSERT AT ALL, and is still reported as copied", () => {
  /* 12 of the real 42 tables are empty. `INSERT INTO t (...) VALUES` with no
     rows is a syntax error, so this is not a tidiness point. */
  const db = populated();
  const { connection, sql } = recorder();

  return copyRows(db, connection, ["never_written"]).then((result) => {
    assert.deepEqual(result.tables, [{ table: "never_written", rows: 0 }]);
    assert.equal(sql.filter((s) => s.startsWith("INSERT")).length, 0);
    db.close();
  });
});

/* ── Batching, which is a hard limit and not a tuning knob ────────────────── */

test("A BATCH NEVER EXCEEDS POSTGRES'S 65535 BIND PARAMETERS", () => {
  /* The protocol carries the parameter count as an unsigned 16-bit integer, so
     this is a wire-format ceiling rather than a performance choice. The real
     schema's widest table has 30 columns; a 65-column one would silently
     cross it at the batch size a narrow table is happy with, and the error —
     "bind message has 65535 parameter formats but N parameters" — names
     nothing that would lead a reader here. */
  for (const columns of [1, 2, 22, 30, 64, 200, 1000]) {
    const size = batchRows(columns);
    assert.ok(size >= 1, `${columns} columns produced a batch of ${size}`);
    assert.ok(size * columns <= 65535, `${columns} columns x ${size} rows exceeds the limit`);
  }
});

test("AND A TABLE WIDER THAN THE LIMIT STILL COPIES ONE ROW AT A TIME", () => {
  // 65536 columns cannot happen — Postgres caps a table at 1600 — but a
  // batch size of 0 would loop forever, which is worse than any error.
  assert.equal(batchRows(70_000), 1);
});

/* ── Identifiers, which cannot be parameters ──────────────────────────────── */

test("AN IDENTIFIER IS QUOTED, AND ANYTHING THAT IS NOT ONE IS REFUSED", () => {
  /* Table and column names come out of the source's own catalogue, so this is
     not a user-input path today. It is a guard rather than a sanitiser: the
     names are interpolated into SQL because they CANNOT be bound as
     parameters, and the one thing that must never happen is that becoming
     true of a value too. */
  assert.equal(identifier("transactions"), '"transactions"');
  assert.equal(identifier("_x1"), '"_x1"');
  for (const bad of ['a"b', "a b", "a;b", "a-b", "1a", "", "drop table x"]) {
    assert.throws(() => identifier(bad), /identifier/i, `${JSON.stringify(bad)} was accepted`);
  }
});

/* ── The refusal ──────────────────────────────────────────────────────────── */

test("A POPULATED TARGET IS REPORTED TABLE BY TABLE, so the refusal can say what it found", () => {
  /* Both tables answer, because `count(*)` on a real Postgres ALWAYS returns
     exactly one row — an empty table answers 0 rather than answering nothing.
     A fake that returned no rows for the empty table would be testing a case
     the server cannot produce. */
  const { connection, sql } = recorder({
    'FROM "users"': [{ n: "3" }],
    'FROM "accounts"': [{ n: "0" }],
  });

  return populatedTargetTables(connection, ["users", "accounts"]).then((found) => {
    /* `count(*)` is a bigint and `pg` hands a bigint back as a STRING rather
       than narrowing it to a double — the same conversion `pgDriver.read`
       needed for `version`. Left as a string it compares unequal to every
       number and the refusal never fires. */
    assert.deepEqual(found, [{ table: "users", rows: 3 }]);
    assert.equal(sql.length, 2, "one count per table, and no count of the whole database");
  });
});

test("SOURCE COUNTS ARE READ PER TABLE, and an empty table counts as zero rather than as absent", () => {
  const db = populated();

  const counts = sourceCounts(db, ["users", "never_written", "transactions"]);

  assert.deepEqual([...counts], [["users", 1], ["never_written", 0], ["transactions", 1]]);
  db.close();
});

/* ── The count nothing inside the agreement could notice ─────────────────── */

test("THE REAL SQLITE CHAIN PRODUCES EXACTLY THE NUMBER OF SEQUENCES THIS BUILD EXPECTS", async () => {
  /* `sequencePlans` is the single source of WHICH tables have sequences, and
     both the copier and the verifier ask it — so a plan that silently lost a
     table would be set and checked identically, and the verifier would report
     24 of 24 correct with nothing amiss. There is no observer inside that
     agreement, which is the same structural blindness that makes the sequence
     checks the only ones of their kind in this repository.

     This is the outside observer, and it is built from `migrations/sqlite`
     rather than from a fixture on purpose: the number being asserted is a
     property of the SHIPPED schema, and a fixture would only agree with
     itself. ADR-0004 counted 25 of the 42 tables; ADR-0008's `health_scores`
     made it 26 of 43, and ADR-0010's `api_audit` 27 of 44. */
  const db = new Database(":memory:");
  await applyMigrations(sqliteDriver(db), migrationsIn("migrations/sqlite"));

  assert.equal(sequencePlans(db).length, EXPECTED_SEQUENCES);
  db.close();
});

test("AND THE SCHEMA'S TABLE AND VIEW COUNTS ARE WHAT THE COPIER WILL WALK", async () => {
  const db = new Database(":memory:");
  await applyMigrations(sqliteDriver(db), migrationsIn("migrations/sqlite"));

  /* 44 base tables (ADR-0004's 42, ADR-0008's `health_scores` and ADR-0010's `api_audit`, `personal_access_tokens` and khipu-private#241's `idempotency_keys`; 45 base tables) and the one view, per ADR-0004 — and `schema_migrations`
     excluded, which is the case that only exists because a chain-built source
     HAS that table while the real database does not. */
  const tables = copyableTables(db);
  // +1 for `staged_imports` (khipu-private#249), +1 for `state_provisions` (khipu-private#63), +1 for `user_identities` (khipu-private#304), +1 for `link_intents` (khipu-private#310), +3 for the Tax pack's state (#46), +1 for `tax_classifications` (#47), +1 for its filed snapshots (#51), +1 for `work_expenses` (#58), +1 for `tax_occupations` (#61), +2 for `consents` and `consent_states` (#79), +1 for `route_comparisons` (#85), +1 for `removed_identities` (ADR-0040), +1 for `security_labels` (ADR-0041), +1 for `wrapped_snapshots` (ADR-0042), -1 for `work_expenses` dropped (#175), -1 for `tax_classifications` dropped (#176), -1 for `financing_events` dropped (#179), -3 for `goals`, `goal_funding` and `state_provisions` dropped (#173), -1 for `advice` dropped (#174). -5 for the Tax pack's three, its filed snapshots and `tax_occupations` dropped (#177), -1 for `ai_calls` dropped (#180), +3 for `app_sessions`, `app_session_codes` and `app_session_tokens` (ADR-0045), +2 for `precomputed_results` and `precomputed_counters` (ADR-0050).
  assert.equal(tables.length, 55);
  assert.ok(!tables.includes("schema_migrations"));
  assert.ok(!tables.includes("transaction_allocations"), "the view is not copied");
  db.close();
});

/* ── A driver error becomes text exactly once ─────────────────────────────── */

test("A FAILED INSERT IS REPORTED WITHOUT THE ROW POSTGRES PUT IN `detail`", () => {
  /* THE FIELD THAT LEAKS IS `detail`, AND IT IS NOT HYPOTHETICAL. On a
     constraint violation Postgres sends `Failing row contains (...)` with
     every column of the offending row, and `pg` hangs it on the error as
     `err.detail`. On these tables that is a balance, a counterparty or an
     encrypted credential. The scripts' safety used to rest on their happening
     to print `.message`; this is the assertion that makes it a mechanism.

     `console.error(err)` — printing the whole error — is what this forbids,
     and it is the most natural thing in the world to write. */
  const err = Object.assign(
    new Error('duplicate key value violates unique constraint "transactions_pkey"'),
    {
      code: "23505",
      detail: "Failing row contains (28684, u1, acct-1, 2026-01-01, -1234.56, EUR, "
        + "SOME COUNTERPARTY, NL00BANK0123456789).",
      table: "transactions",
      where: "SQL statement \"INSERT INTO transactions\"",
    },
  );

  const text = reportableError(err);

  assert.match(text, /violates unique constraint/, "the diagnosis survives");
  assert.match(text, /transactions_pkey/, "and it still names the constraint");
  assert.ok(!text.includes("Failing row contains"), "the row reached the report");
  assert.ok(!text.includes("NL00BANK0123456789"), "an IBAN-shaped value reached the report");
  assert.ok(!text.includes("1234.56"), "an amount reached the report");
  assert.ok(!text.includes("SOME COUNTERPARTY"), "a counterparty reached the report");
});

test("AND SOMETHING THROWN THAT IS NOT AN ERROR STILL PRODUCES A STRING", () => {
  // `throw "oops"` is legal and a `.message` read on it is `undefined`, which
  // would report the failure as the word "undefined".
  assert.equal(reportableError("a bare string"), "a bare string");
  assert.equal(reportableError(undefined), "undefined");
});

/* ── The target's own tables ──────────────────────────────────────────────── */

test("A TABLE ABSENT FROM THE SOURCE IS LEFT OUT OF THE SOURCE COUNTS, not counted as zero", () => {
  /* The caller compares over the UNION of both databases' tables, so it
     legitimately asks about tables the source does not have. Counting those as
     0 would report "sqlite 0, postgres 7" — a difference in rows — when the
     truth is "sqlite has no such table", which is a different bug. */
  const db = populated();

  const counts = sourceCounts(db, ["users", "not_in_the_source"]);

  assert.deepEqual([...counts], [["users", 1]]);
  db.close();
});

test("A MISSING TABLE IN THE TARGET IS SKIPPED BY THE REFUSAL RATHER THAN RAISED", () => {
  /* `count(*)` on a missing relation raises 42P01 — it does NOT return zero
     rows, which is what the first version of this guarded for. A table absent
     from the target is not a reason to refuse a copy INTO it; it is a
     difference, and `compareCounts` is what reports it. */
  const sql: string[] = [];
  const connection: PgConnection = {
    async query(text) {
      sql.push(text);
      if (text.includes('"gone"')) {
        throw Object.assign(new Error('relation "gone" does not exist'), { code: "42P01" });
      }
      return { rows: [{ n: "4" }] };
    },
  };

  return populatedTargetTables(connection, ["users", "gone"]).then((found) => {
    assert.deepEqual(found, [{ table: "users", rows: 4 }]);
    assert.equal(sql.length, 2, "it still asked about both");
  });
});

test("BUT ANY OTHER POSTGRES ERROR IS NOT SWALLOWED", () => {
  /* A permission failure, a dropped connection or a syntax error must not read
     as "that table is empty" — which is what a bare catch would have made
     them, and it would have let the refusal pass on a target it never managed
     to look at. */
  const connection: PgConnection = {
    async query() {
      throw Object.assign(new Error("permission denied for table users"), { code: "42501" });
    },
  };

  return assert.rejects(
    () => populatedTargetTables(connection, ["users"]),
    /permission denied/,
  );
});
