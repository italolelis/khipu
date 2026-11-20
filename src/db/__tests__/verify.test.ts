import assert from "node:assert/strict";
import { test } from "node:test";
import type { PgConnection } from "@/db/migrate";
import {
  compareCounts,
  danglingReferences,
  verificationFailed,
  describeVerification,
  foreignKeyEdges,
  sequenceProblems,
  targetCounts,
  type ForeignKeyEdge,
  type SequenceCheck,
} from "@/db/verify";

/* ---------------------------------------------------------------------------
   The verifier's judgements, with no server.

   WHAT IS BEING TESTED HERE IS WHEN IT SAYS NO. The verifier's whole value is
   that it fails — a version that passed unconditionally would be indis-
   tinguishable from this one on a migration that went well, and every
   migration goes well until one does not. So every case below is a way for it
   to be wrong that must be reported, and the passing cases are here to pin
   down that it does not cry wolf on the two states that are legitimately fine:
   an empty table, and a sequence sitting far above the rows that remain.

   THE SEQUENCE ASSERTIONS ARE THE ONLY CHECK OF THEIR KIND IN THE REPOSITORY.
   SQLite has no sequences, so no amount of test-suite coverage on the SQLite
   store can catch a sequence left behind — it is structurally invisible to CI,
   and it surfaces as a duplicate-key error on the first insert into that
   table, in production. That is why this file asserts the arithmetic rather
   than leaving it to the live test.
--------------------------------------------------------------------------- */

function recorder(answers: Record<string, unknown[]> = {}) {
  const sql: string[] = [];
  const connection: PgConnection = {
    async query(text) {
      sql.push(text);
      const key = Object.keys(answers).find((k) => text.includes(k));
      return { rows: key ? answers[key]! : [] };
    },
  };
  return { connection, sql };
}

/* ── Row counts ───────────────────────────────────────────────────────────── */

test("IDENTICAL COUNTS ARE NO DIFFERENCE AT ALL", () => {
  const source = new Map([["transactions", 13238], ["users", 1], ["periods", 0]]);
  const target = new Map([["transactions", 13238], ["users", 1], ["periods", 0]]);

  assert.deepEqual(compareCounts(source, target), []);
});

test("A SHORTFALL IS REPORTED WITH BOTH NUMBERS, because one of them is the diagnosis", () => {
  /* "13238 expected, 13237 found" is a dropped row. "13238 expected, 26476
     found" is the copy having run twice. They need completely different
     responses and a single "mismatch" tells the operator neither. */
  const source = new Map([["transactions", 13238]]);
  const target = new Map([["transactions", 13237]]);

  assert.deepEqual(compareCounts(source, target), [
    { table: "transactions", source: 13238, target: 13237 },
  ]);
});

test("AND A SURPLUS IS A DIFFERENCE TOO, which a `<` comparison would have passed", () => {
  /* The tempting form of this check is "did everything arrive", and it passes
     a target holding twice the history. Re-running a copy into a populated
     target is exactly how that happens, and it is the case the refusal exists
     to prevent — so the verifier has to be able to see it independently,
     rather than trusting the refusal to have worked. */
  const source = new Map([["holdings", 21]]);
  const target = new Map([["holdings", 42]]);

  assert.deepEqual(compareCounts(source, target), [
    { table: "holdings", source: 21, target: 42 },
  ]);
});

test("A TABLE MISSING FROM THE TARGET IS A DIFFERENCE AND NOT A CRASH", () => {
  /* A table the target has never heard of reads as `undefined`, and
     `undefined !== 0` is true for the wrong reason. Reported as an absent
     table with its source count, because "the migration skipped a table" and
     "the migration emptied a table" are different bugs. */
  const source = new Map([["tranches", 0], ["transactions", 13238]]);
  const target = new Map([["transactions", 13238]]);

  assert.deepEqual(compareCounts(source, target), [
    { table: "tranches", source: 0, target: undefined },
  ]);
});

test("AND A TABLE IN THE TARGET THAT THE SOURCE DOES NOT HAVE IS ALSO REPORTED", () => {
  const source = new Map([["users", 1]]);
  const target = new Map([["users", 1], ["surprise", 7]]);

  assert.deepEqual(compareCounts(source, target), [
    { table: "surprise", source: undefined, target: 7 },
  ]);
});

test("COUNTS ARE READ ONE TABLE AT A TIME, and a bigint string becomes a number", () => {
  const { connection, sql } = recorder({
    'FROM "users"': [{ n: "1" }],
    'FROM "transactions"': [{ n: "13238" }],
  });

  return targetCounts(connection, ["users", "transactions"]).then((counts) => {
    assert.deepEqual([...counts], [["users", 1], ["transactions", 13238]]);
    assert.ok(sql.every((s) => /^SELECT count\(\*\) AS n FROM "\w+"$/.test(s)), sql.join(" | "));
  });
});

/* ── Sequences: the check CI structurally cannot perform ──────────────────── */

const check = (over: Partial<SequenceCheck> = {}): SequenceCheck => ({
  table: "transactions",
  column: "id",
  sequence: "transactions_id_seq",
  nextValue: 28684,
  maxLiveId: 13238,
  issued: 28683,
  ...over,
});

test("A SEQUENCE ABOVE EVERY LIVE ID AND ABOVE EVERYTHING SQLITE ISSUED IS FINE", () => {
  assert.deepEqual(sequenceProblems([check()]), []);
});

test("A SEQUENCE AT THE HIGHEST LIVE ID IS A PROBLEM, because the NEXT id is the one that matters", () => {
  /* Off by exactly one is the whole failure. A sequence whose next value
     EQUALS an existing id does not look wrong in `pg_sequences` — it looks
     like it is "at" the right place — and the first insert into the table
     fails on the primary key. */
  const problems = sequenceProblems([check({ nextValue: 13238, maxLiveId: 13238 })]);

  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /transactions_id_seq/);
  assert.match(problems[0]!, /13238/);
  /* THE MESSAGE, AND NOT JUST THE COUNT. Both of this function's checks fire
     on a realistic collision — a sequence at the live maximum is also at or
     below what SQLite issued — so asserting "one problem" alone passes when
     the collision check is broken and the issued-id check happens to cover
     for it. Turning `<=` into `<` was tried: the count stayed at 1 and the
     test stayed green. The distinguishing phrase is what fails. */
  assert.match(problems[0]!, /fails on the primary key/,
    "reported as an id collision, rather than by the weaker issued-id check behind it");
});

test("AND A SEQUENCE BELOW THE HIGHEST LIVE ID IS THE SAME PROBLEM, reported once", () => {
  const problems = sequenceProblems([check({ nextValue: 500, maxLiveId: 13238, issued: 400 })]);

  assert.equal(problems.length, 1, "one sequence, one complaint, not two overlapping ones");
  assert.match(problems[0]!, /fails on the primary key/);
});

test("A SEQUENCE BEHIND AN ID SQLITE ALREADY ISSUED IS A PROBLEM EVEN WITH NO ROW TO COLLIDE WITH", () => {
  /* This is the check that `max(id)` alone cannot make, and the reason
     ADR-0004 advances to `sqlite_sequence` instead. `period_lines` and
     `property_valuations` in the real database are EMPTY and have issued ids;
     a sequence left at 1 there passes every collision test there is, and then
     re-issues ids the history has already used — in a schema whose stated
     design is that a re-import can be recognised rather than merged. */
  const problems = sequenceProblems([
    check({ table: "period_lines", sequence: "period_lines_id_seq", nextValue: 1, maxLiveId: undefined, issued: 87 }),
  ]);

  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /period_lines_id_seq/);
  assert.match(problems[0]!, /87/);
  // And by the issued-id check specifically — there is no live row to collide
  // with, so the collision check cannot be what caught this.
  assert.match(problems[0]!, /Ids would be reused/);
});

test("A SEQUENCE ABOUT TO RE-ISSUE THE EXACT LAST ID SQLITE USED IS A PROBLEM", () => {
  /* The boundary, and it is the shape of a real mistake rather than a
     hypothetical one: `setval(seq, 28683, false)` leaves the sequence about to
     issue 28683, which is an id the source has already used, where
     `setval(seq, 28683, true)` leaves it about to issue 28684. The two calls
     differ by one character and by one id, and the table this matters most for
     has 15,000 discarded ids below that number — so nothing about the
     resulting database looks wrong until a re-import is silently merged into
     an existing row.

     Also the mutation test for the comparison itself: turning `<=` into `<`
     here leaves every other case in this file green. */
  const problems = sequenceProblems([
    check({ nextValue: 28683, maxLiveId: undefined, issued: 28683 }),
  ]);

  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /Ids would be reused/);
});

test("AN EMPTY TABLE THAT NEVER ISSUED AN ID IS NOT A PROBLEM — the absent row is not divided by", () => {
  /* `financing_events` and `tranches`: no `sqlite_sequence` row, no rows, and
     a sequence at its own start. All three of those are `undefined` or 1 and
     the verifier has to read that as correct rather than as missing data. The
     first version of a check like this compares against `issued` and treats
     `undefined` as 0 — which is fine — or as NaN, which passes silently
     because every comparison with NaN is false. */
  assert.deepEqual(
    sequenceProblems([
      check({ table: "tranches", sequence: "tranches_id_seq", nextValue: 1, maxLiveId: undefined, issued: undefined }),
      check({ table: "financing_events", sequence: "financing_events_id_seq", nextValue: 1, maxLiveId: undefined, issued: undefined }),
    ]),
    [],
  );
});

test("A SEQUENCE WHOSE NEXT VALUE IS NOT A NUMBER IS A PROBLEM, not a passing check", () => {
  /* `last_value` arrives from `pg` as a bigint string. If that conversion is
     ever dropped, every comparison below becomes a string-versus-number
     coercion and `"1" > 13238` is false — so the check would report the
     collision, which is the safe direction. `NaN` is the unsafe one: it makes
     every comparison false and the verifier passes everything. */
  const problems = sequenceProblems([check({ nextValue: Number.NaN })]);

  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /not a number|NaN/i);
});

/* ── Referential integrity, which a row count cannot see ─────────────────── */

const edge = (over: Partial<ForeignKeyEdge> = {}): ForeignKeyEdge => ({
  constraint: "transactions_account_id_accounts_id_fk",
  child: "transactions",
  childColumn: "account_id",
  parent: "accounts",
  parentColumn: "id",
  ...over,
});

test("A DANGLING REFERENCE IS FOUND BY AN ANTI-JOIN, not inferred from the insertion order", () => {
  /* The copy inserts parents before children, so in principle nothing can
     dangle. "In principle" is the problem: that claim rests on the
     topological sort being right, and the sort is derived from the SOURCE's
     foreign keys while the constraints being satisfied are the TARGET's. If
     the two ever disagree — a key present in one declaration and not the
     other — the copy succeeds, the row counts match, and a reference points
     at nothing. */
  const { connection, sql } = recorder({ "LEFT JOIN": [{ n: "3" }] });

  return danglingReferences(connection, [edge()]).then((found) => {
    assert.deepEqual(found, [{ edge: edge(), rows: 3 }]);
    assert.match(sql[0]!, /FROM "transactions"/);
    assert.match(sql[0]!, /LEFT JOIN "accounts"/);
    assert.match(sql[0]!, /"account_id" IS NOT NULL/);
    assert.match(sql[0]!, /"id" IS NULL/);
  });
});

test("AND A CLEAN EDGE IS NOT REPORTED", () => {
  const { connection } = recorder({ "LEFT JOIN": [{ n: "0" }] });

  return danglingReferences(connection, [edge()]).then((found) => {
    assert.deepEqual(found, []);
  });
});

test("A COMPOSITE FOREIGN KEY IS REPORTED AS UNCHECKED RATHER THAN SKIPPED", () => {
  /* All 67 of the baseline's keys are single-column today, checked against the
     applied schema rather than assumed. A composite one added later cannot be
     anti-joined by the query above, and the honest outcome is the verifier
     SAYING it did not check it — a checker that silently narrows its own scope
     is worse than one that is absent, because its green result is read as
     coverage it does not have. */
  const { connection } = recorder({ conname: [{ conname: "pair_fk", child: "a", parent: "b", columns: "2" }] });

  return foreignKeyEdges(connection).then(({ edges, unchecked }) => {
    assert.deepEqual(edges, []);
    assert.deepEqual(unchecked, ["pair_fk"]);
  });
});

/* ── What it prints ───────────────────────────────────────────────────────── */

test("THE REPORT NAMES TABLES AND COUNTS AND NOTHING ELSE", () => {
  /* `AGENTS.md` § Data safety, as an assertion rather than as a habit: the
     verifier reads every table in a real financial history, and the obvious
     helpful thing to print when a count differs — a sample of the rows — would
     put balances, counterparties and an encrypted credential into a log. A row
     count is not a figure about anybody's money. */
  const lines = describeVerification({
    tablesCompared: 42,
    foreignKeysChecked: 67,
    differences: [{ table: "transactions", source: 13238, target: 13237 }],
    sequences: [check({ nextValue: 13238, maxLiveId: 13238 })],
    dangling: [{ edge: edge(), rows: 2 }],
    unchecked: [],
    probed: [],
  });

  const text = lines.join("\n");
  assert.match(text, /transactions/);
  assert.match(text, /13238/);
  assert.match(text, /transactions_account_id_accounts_id_fk/);
  // Nothing that could only have come from reading a row's contents.
  assert.doesNotMatch(text, /EUR|IBAN|€|\$/);
});

test("AND A CLEAN VERIFICATION SAYS SO IN ONE LINE, with the counts it compared", () => {
  const lines = describeVerification({
    tablesCompared: 42,
    foreignKeysChecked: 67,
    differences: [],
    sequences: [check()],
    dangling: [],
    unchecked: [],
    probed: [],
  });

  assert.match(lines.join("\n"), /1 sequence/);
  assert.ok(!lines.join("\n").toLowerCase().includes("failed"), lines.join("\n"));
});

/* ── An edge that was not checked is a failure, not a footnote ───────────── */

const clean = (over: Partial<Parameters<typeof describeVerification>[0]> = {}) => ({
  tablesCompared: 42,
  foreignKeysChecked: 67,
  differences: [],
  sequences: [check()],
  dangling: [],
  unchecked: [],
  probed: [],
  ...over,
});

test("A CONSTRAINT THE VERIFIER COULD NOT CHECK FAILS THE VERIFICATION", () => {
  /* IT USED TO EXIT 0. `unchecked` was neither counted by
     `verificationFailed` nor allowed to suppress the "every foreign key
     resolves" line, so a verifier that had skipped an edge printed a clean
     result and returned success — a green answer read as coverage it did not
     have, which this file's own header calls worse than an absent checker.

     Only a composite foreign key can reach it, and the schema has none, so
     this can fire only on a change that adds one. Then it fails and somebody
     decides deliberately, which is the whole point. */
  assert.equal(verificationFailed(clean({ unchecked: ["some_composite_fk"] })), true);
  assert.equal(verificationFailed(clean()), false, "and a fully checked one passes");
});

test("AND THE REPORT SAYS IT FAILED RATHER THAN CLAIMING EVERY KEY RESOLVES", () => {
  const text = describeVerification(clean({ unchecked: ["pair_fk"] })).join("\n");

  assert.match(text, /pair_fk/);
  assert.match(text, /FAILED/);
  assert.doesNotMatch(text, /every reference resolves/,
    "it must not print a clean foreign-key line beside an unchecked constraint");
});

test("A PASS STATES HOW MANY FOREIGN KEYS IT ACTUALLY CHECKED", () => {
  /* "Every foreign key resolves" was printed whether 67 edges had been
     examined or 60, which makes the sentence true of whatever it happened to
     look at. The number is what lets a reader compare it against the 67 the
     schema declares. */
  const text = describeVerification(clean()).join("\n");

  assert.match(text, /all 67 foreign keys checked/);
});
