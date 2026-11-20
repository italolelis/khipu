import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  candidateIdentifiers, overLongIdentifiers, POSTGRES_IDENTIFIER_LIMIT,
} from "@/db/sql-identifiers";

/* ---------------------------------------------------------------------------
   Every identifier the Postgres chain declares is one Postgres will keep.

   THE FAILURE THIS REPLACES WAS FOUND BY READING `psql` OUTPUT. One constraint
   name was 64 bytes against a 63-byte limit, so the server truncated it,
   emitted a `NOTICE`, and exited 0 with a database whose constraint had a name
   the migration did not contain. Nothing in the repo noticed for the reason
   that makes this worth a test of its own: `schema:parity` compares the two
   Drizzle DECLARATIONS, `migrations:check` applies the SQLITE chain, and
   `migrations:generated` asserts the committed SQL is what the schemas
   generate — which it was, truncated name and all. All three were green while
   the notice was being printed.

   ON THE SQL RATHER THAN THE SCHEMA OBJECTS, deliberately. The SQL is what the
   server reads, and one statement in the file reaches it by a path no walk
   over the Drizzle tables covers: the `transaction_allocations` view is
   appended by `scripts/migrations-generate.ts` as text from
   `src/db/allocations.ts`, and its name is not even quoted.

   THE SECOND CHECK, NOT THE ONLY ONE. `scripts/migrations-generate.ts` asserts
   the same rule from `src/db/sql-identifiers.ts` — on its own output and on
   what is on disk, so a hand edit fails there too. This one is the half that
   runs in `npm run test:unit` with no Postgres and no drizzle-kit anywhere
   near it, which is what makes it a check that actually gets run.
--------------------------------------------------------------------------- */

const CHAIN = "migrations/postgres";

const files = readdirSync(CHAIN).filter((f) => f.endsWith(".sql")).sort();
const sqlOf = (file: string) => readFileSync(join(CHAIN, file), "utf8");

/**
 * The name khipu-private#163 was about, rebuilt rather than remembered.
 *
 * It is what drizzle derives for that table with no `name:` on the primary
 * key — table, then every column, then `_pk` — so this is also the exact
 * string that comes back the day somebody deletes the `name:`.
 */
const DERIVED_64 = "property_proposal_dismissals"
  + "_user_id_property_id_proposal_key_pk";

test("the migration chain has Postgres files to check, so the rest of this file is not vacuous", () => {
  /* The guard that matters most here. Every assertion below reduces to "this
     list is empty", and a glob that matched nothing, a renamed directory or a
     scan that silently stopped finding identifiers would satisfy all of them
     at once. */
  assert.ok(files.length > 0, `${CHAIN} holds no .sql files`);

  const identifiers = files.flatMap((f) => candidateIdentifiers(sqlOf(f)));
  assert.ok(identifiers.length > 100,
    `the scan found only ${identifiers.length} identifiers across ${files.length} files, `
    + "which is too few for a 42-table baseline — it has stopped reading the SQL");
  assert.ok(identifiers.includes("property_proposal_dismissals"),
    "the scan does not see double-quoted identifiers");
  assert.ok(identifiers.includes("transaction_allocations"),
    "the scan does not see the view's UNQUOTED name, which is the one statement "
    + "in the file that no schema walk covers either");
});

test("EVERY IDENTIFIER THE POSTGRES BASELINE DECLARES IS 63 BYTES OR FEWER — the acceptance criterion", () => {
  for (const file of files) {
    const overLong = overLongIdentifiers(sqlOf(file));

    assert.deepEqual(overLong, [],
      `${join(CHAIN, file)} declares identifiers Postgres would truncate:\n`
      + overLong.map((o) => `  ${o.bytes} bytes: ${o.identifier}`).join("\n"));
  }
});

test("and the primary key that was renamed is still a primary key over all three columns", () => {
  /* BECAUSE A MISSING CONSTRAINT WOULD ALSO EMIT NO NOTICE. The check above is
     satisfied by deleting the constraint, which is a worse database than the
     one with the truncated name — so the shape is asserted rather than just
     the absence of the symptom. Nothing else looks at the Postgres SQL for
     this: `schema-parity.ts` reads the Drizzle objects, and
     `migrations-match-schema.test.ts` applies the SQLite chain. */
  const sql = sqlOf("000001_baseline.up.sql");

  assert.match(sql,
    /CONSTRAINT "property_proposal_dismissals_pk" PRIMARY KEY\("user_id","property_id","proposal_key"\)/,
    "the property_proposal_dismissals primary key is not declared over its three "
    + "columns under the shortened name");
  assert.doesNotMatch(sql, new RegExp(DERIVED_64),
    "the 64-byte derived name is back in the baseline — the `name:` on the primary "
    + "key in src/db/schema.pg.ts has been dropped");
});

test("A DELIBERATELY OVER-LONG NAME FAILS THE CHECK, which is the only proof the check works", () => {
  /* Injected into the real baseline rather than a synthetic string, so what is
     exercised is the file this test actually guards. Putting the name back is
     precisely the regression: it is what regenerating after a deleted `name:`
     produces. */
  assert.equal(new TextEncoder().encode(DERIVED_64).length, 64,
    "the name this test injects is no longer over the limit, so it proves nothing");

  const baseline = sqlOf("000001_baseline.up.sql");
  const reverted = baseline.replace("property_proposal_dismissals_pk", DERIVED_64);
  assert.notEqual(reverted, baseline, "the shortened name is no longer in the baseline");

  const overLong = overLongIdentifiers(reverted);

  assert.deepEqual(overLong, [{ identifier: DERIVED_64, bytes: 64 }],
    `a ${DERIVED_64.length}-byte identifier was not reported: ${JSON.stringify(overLong)}`);
});

test("the limit is 63 and not 64, asserted either side of the boundary", () => {
  /* THE OFF-BY-ONE IS THE WHOLE BUG, and `NAMEDATALEN` being 64 is what makes
     64 the tempting wrong answer. A future tidy of the constant to 64 — or
     down to a rounder 60 — fails here. */
  assert.equal(POSTGRES_IDENTIFIER_LIMIT, 63,
    "the limit is NAMEDATALEN - 1 = 63, a Postgres compile-time constant");

  const at = "a".repeat(63);
  const over = "a".repeat(64);

  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "${at}" (x int);`), [],
    "63 bytes is the longest name Postgres keeps and must pass");
  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "${over}" (x int);`),
    [{ identifier: over, bytes: 64 }], "64 bytes is one too many and must fail");
});

test("length is measured in bytes, so a name of 63 CHARACTERS can still be too long", () => {
  /* `NAMEDATALEN` sizes a byte buffer. 62 ASCII characters and one two-byte
     character is 63 characters and 64 bytes, and Postgres truncates it. A
     check written with `.length` passes this and is wrong. */
  const name = `${"a".repeat(62)}é`;
  assert.equal(name.length, 63);
  assert.equal(new TextEncoder().encode(name).length, 64);

  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "${name}" (x int);`),
    [{ identifier: name, bytes: 64 }],
    "a 63-character, 64-byte identifier was not reported, so the check is counting "
    + "characters rather than bytes");
});

/* ---------------------------------------------------------------------------
   THE SCANNER CANNOT REPORT A FILE CLEAN BY LOSING ITS PLACE IN IT.

   The first version of this check scanned for `'…'` with no notion of dollar
   quoting, so `SELECT $$ don't $$` opened a string that never closed and every
   identifier after it went unread. The answer came back empty, which is
   spelled exactly like "nothing is too long", and a 64-byte name after that
   line passed. A silent false pass in a hand-rolled scanner is worse than no
   scanner: the green tick is what stops anyone looking.

   So each construct below is either lexed properly or refused by name, and
   the tests are written from the attacker's side — every case is one that USED
   TO PASS, or one that must keep working so the refusals cannot be blamed for
   a false alarm.
--------------------------------------------------------------------------- */

/** An identifier one byte over, for the cases that turn on reaching it. */
const OVER = "x".repeat(64);

test("DOLLAR QUOTING IS REFUSED RATHER THAN MISREAD, which is the silent pass this replaced", () => {
  for (const body of ["$$ don't $$", "$body$ it's fine $body$"]) {
    assert.throws(
      () => overLongIdentifiers(`CREATE VIEW v AS SELECT ${body};\nCREATE TABLE "${OVER}" (a int);`),
      /cannot lex the SQL.*\$/s,
      `${body} did not refuse: an apostrophe in a dollar-quoted body is what used to `
      + "swallow the rest of the file");
  }
});

test("and so are the escape-string forms, whose backslash escapes the closing quote", () => {
  assert.throws(() => overLongIdentifiers(`SELECT E'it\\'s';\nCREATE TABLE "${OVER}" (a int);`),
    /an `E'…'` escape string/);
  assert.throws(() => overLongIdentifiers(`SELECT U&'\\0041';\nCREATE TABLE "${OVER}" (a int);`),
    /a `U&` unicode escape/);
});

test("running off the end of a string, an identifier or a comment is an ERROR, not an end of input", () => {
  /* The shape every silent pass had: input ran out mid-construct and the
     scanner treated that as the construct closing. */
  assert.throws(() => overLongIdentifiers(`SELECT 'oops;\nCREATE TABLE "${OVER}" (a int);`),
    /an unterminated string literal/);
  assert.throws(() => overLongIdentifiers(`CREATE TABLE "oops (a int);\nSELECT "${OVER}";`),
    /an unterminated quoted identifier/);
  assert.throws(() => overLongIdentifiers(`/* oops\nCREATE TABLE "${OVER}" (a int);`),
    /an unterminated block comment/);
});

test("an escaped \"\" inside a quoted identifier is ONE name, not two shorter ones", () => {
  /* Two 40-byte halves are each legal; the name Postgres actually stores is
     81 bytes and would be truncated. Read as two identifiers it passes. */
  const half = "y".repeat(40);
  const joined = `${half}"${half}`;
  assert.equal(new TextEncoder().encode(joined).length, 81);

  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "${half}""${half}" (a int);`),
    [{ identifier: joined, bytes: 81 }],
    "a name long only because `\"\"` joins its halves was read as two short names");
});

test("a newline inside a quoted identifier does not hide it", () => {
  const name = `${"y".repeat(30)}\n${"y".repeat(34)}`;
  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "${name}" (a int);`),
    [{ identifier: name, bytes: 65 }],
    "a quoted identifier containing a newline was not matched at all");
});

test("the legal constructs the refusals sit next to still lex, so they cannot cause a false alarm", () => {
  /* A refusal that fires on ordinary SQL would be reverted within a week, and
     rightly. `''` is SQL's own escape and Postgres nests block comments. */
  assert.deepEqual(overLongIdentifiers(`CREATE TABLE t (a text DEFAULT 'don''t');`), [],
    "a doubled '' inside a literal is an escaped quote and must lex");
  assert.deepEqual(overLongIdentifiers("/* outer /* inner */ still comment */\nSELECT 1;"), [],
    "Postgres nests block comments and so must this");

  /* And the four real files, which is the case that actually matters. */
  for (const file of files) {
    assert.doesNotThrow(() => candidateIdentifiers(sqlOf(file)),
      `${file} no longer lexes`);
  }
});

test("a long name in a COMMENT or a string literal is not a declaration of one", () => {
  /* The trap this repo has already fallen into once, recorded in
     `scripts/migrations-generate.ts`: its transaction check first scanned raw
     text and matched the header sentence explaining why the file carries no
     `BEGIN`, so the way to make the check pass was to delete the explanation.
     A check that makes the file less legible to satisfy itself is worse than
     no check, and these files are mostly prose. */
  const over = "a".repeat(64);

  assert.deepEqual(overLongIdentifiers(`/* it was once called ${over} */\nCREATE TABLE "t" (x int);`), [],
    "a name mentioned in a block comment was read as declared");
  assert.deepEqual(overLongIdentifiers(`-- once called ${over}\nCREATE TABLE "t" (x int);`), [],
    "a name mentioned in a line comment was read as declared");
  assert.deepEqual(overLongIdentifiers(`CREATE TABLE "t" (x text DEFAULT '${over}');`), [],
    "a string literal was read as an identifier");
});
