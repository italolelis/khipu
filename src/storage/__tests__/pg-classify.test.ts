import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, globSync } from "node:fs";
import { SQLITE_ONLY, declaredSqliteOnly } from "../../../scripts/pg-classify";

/* ---------------------------------------------------------------------------
   THE DECLARATION IS THE PART OF THE HARNESS THAT CAN LIE, SO IT IS THE PART
   WITH TESTS.

   `npm run test:pg` does not RUN a file that declares itself about SQLite
   specifically. That is correct for a file whose subject is something SQLite has
   and Postgres does not — the view-sync workaround, the generated SQL fragment
   — and reporting such a file's mismatch as a cross-adapter disagreement is a
   false alarm in the one command that exists to raise real ones. It is also,
   exactly, a mechanism that can excuse a check from ever running, which is the
   failure this repository keeps finding and killing.

   SO THE MARKER HAS TO CARRY A REASON, and the reason has to name coverage that
   exists. Both halves are tested below: a bare marker is not a declaration, a
   marker below the header is one the next reader of the header never sees, and
   the SET of declared files is pinned with each member's Postgres coverage
   checked as a path that is there and is itself run.

   khipu-private#149 DELETED THE OTHER HALF OF THIS FILE. Until then `classifyTap` decided
   whether every failure in a file was the missing-query-builder refusal, and
   these tests carried fixtures captured from real `tsx --test --test-reporter=tap`
   runs to pin the two quite different shapes node:test emits. There is no
   `scope.db` and no refusal now — a failure on Postgres is a failure — so the
   classifier, its fixtures and the tests over them went with it. What is left is
   the rule that cannot be derived from a run.
--------------------------------------------------------------------------- */

test("a file may declare itself SQLite-only, and must give a reason", () => {
  assert.equal(
    declaredSqliteOnly(`/* ${SQLITE_ONLY} the Postgres side lives in __live__ */`),
    "the Postgres side lives in __live__",
    "the comment's own closing delimiter is not part of the argument",
  );
  assert.equal(
    declaredSqliteOnly(
      `/* ${SQLITE_ONLY} the reason wraps\n   across lines, as prose here does */`,
    ),
    "the reason wraps across lines, as prose here does",
    "a reason cut off at the first newline is one no test can hold to anything",
  );
  assert.equal(declaredSqliteOnly("nothing here"), undefined);
});

test("AND IT ONLY COUNTS IN THE FILE'S HEADER, or this very file declares itself", () => {
  /* THE FAILURE THAT MADE THIS RULE. The marker appears twice below this line —
     in a fixture and in the prose of the test about it — so a scan of the whole
     file made THIS file sqlite-only, and `npm run test:pg` stopped running the
     only file that tests the harness. Restricting it to the opening block
     comment is also where the declaration belongs: AGENTS.md asks for a header
     explaining why a file is shaped the way it is, and "this one is about one
     adapter" is that. */
  assert.equal(
    declaredSqliteOnly(readFileSync("src/storage/__tests__/pg-classify.test.ts", "utf8")),
    undefined,
    "the file that defines the marker must not be able to declare itself with it",
  );

  assert.equal(
    declaredSqliteOnly(`/* a header with no marker */\n\n/* ${SQLITE_ONLY} too far down to count */`),
    undefined,
    "a marker below the header is one the next reader of the header never sees",
  );

  /* AND THE DASHED RULE ENDS THE REASON. These headers close with a line of
     hyphens, and the first version captured up to `*\/` — so the one real
     declaration in the repository reported seventy hyphens as part of its
     argument. */
  const withRule = `/* ${SQLITE_ONLY} the Postgres half is in __live__\n`
    + `   ${"-".repeat(60)} */`;
  assert.equal(declaredSqliteOnly(withRule), "the Postgres half is in __live__");
});

test("AND A BARE MARKER IS NOT A DECLARATION, or it becomes a way to silence red", () => {
  /* The whole value of the mechanism is that the reason is written where the
     next reader is. A marker with nothing after it is an opt-out wearing a
     declaration's clothes, and it is what this would decay into the first time
     somebody wanted a failing file to go quiet. */
  assert.equal(declaredSqliteOnly(`/* ${SQLITE_ONLY} */`), undefined);
  assert.equal(declaredSqliteOnly(`// ${SQLITE_ONLY}`), undefined);
  assert.equal(declaredSqliteOnly(`// ${SQLITE_ONLY}   `), undefined);
});

test("and the files that carry it are few, and each names where Postgres IS covered", () => {
  /* A DECLARATION NOBODY READS BACK GOES STALE, and this mechanism is one
     `/* test-pg: sqlite-only because ... *\/` away from being how the whole
     suite stops being checked on Postgres. So the set is asserted rather than
     merely allowed: it is small, and every member points at the file that
     covers the Postgres half. If a batch needs to add one, this assertion is
     the conversation about it.

     `__live__` IS EXCLUDED because those files need a server by definition and
     are never run on SQLite at all, so the declaration would be meaningless
     there.

     khipu-private#149 TOOK THE SET FROM ONE TO THREE, AND EACH ADDITION IS A DIFFERENT
     SHAPE OF THE SAME ARGUMENT: the file's SUBJECT is something SQLite has and
     Postgres does not, so there is no second rendering to run it against.
     `allocations-view-sqlite.test.ts` drives `syncAllocationsView`, which
     exists only because SQLite does not validate a view body at `CREATE VIEW`.
     `fx-sql.test.ts` executes the fragment `toBaseSql` generates, which is used
     by one SQLite `.sql` file and whose Postgres counterpart is explicitly not
     a transliteration of it.

     NONE OF THE THREE IS A FAILING TEST THAT WENT QUIET, which is the
     distinction this whole mechanism turns on, and it is checkable: each names
     the file covering the Postgres half, and those files are asserted below to
     EXIST and to be run. A reason pointing at a file nobody wrote is the way
     this decays. */
  const declared = globSync("src/**/__tests__/*.test.ts")
    .filter((file) => declaredSqliteOnly(readFileSync(file, "utf8")) !== undefined)
    .sort();

  assert.deepEqual(
    declared,
    [
      "src/db/__tests__/schema-version.test.ts",
      "src/lib/__tests__/allocations-view-sqlite.test.ts",
      "src/lib/auth/__tests__/sign-in-legacy-sqlite.test.ts",
      "src/lib/money/__tests__/fx-sql.test.ts",
    ],
    "the set of deliberately SQLite-only test files changed. Each one is a file "
    + "`npm run test:pg` does not run, so each is a hole in the parity suite that "
    + "somebody has to have argued for.",
  );

  /* WHERE THE POSTGRES HALF LIVES, NAMED PER FILE AND CHECKED AS A PATH.

     THE OLD CHECK WAS `/__live__/` FOR EVERY MEMBER, and it was right for the
     one member there was and wrong as a rule. Two of the three above are
     covered by ordinary dual-adapter test files rather than by a live-server
     suite, so a regex over one directory name would have forced a true reason
     to be written falsely to pass. What is actually wanted is that the reason
     names a file and that the file is there — a declaration pointing at
     coverage that does not exist is exactly how this mechanism decays into an
     opt-out. */
  const COVERAGE: Record<string, RegExp> = {
    "src/db/__tests__/schema-version.test.ts": /__live__/,
    "src/lib/__tests__/allocations-view-sqlite.test.ts": /property-proposals\.test\.ts/,
    "src/lib/auth/__tests__/sign-in-legacy-sqlite.test.ts": /store-parity\.test\.ts/,
    "src/lib/money/__tests__/fx-sql.test.ts": /store-parity\.test\.ts/,
  };

  for (const file of declared) {
    const reason = declaredSqliteOnly(readFileSync(file, "utf8"))!;
    assert.match(
      reason,
      COVERAGE[file]!,
      `${file} declares itself SQLite-only but does not name where the Postgres `
      + `half is covered: "${reason}"`,
    );
  }

  /* AND THE NAMED FILES EXIST AND ARE RUN ON POSTGRES. A path in a sentence is
     not coverage; this is the cheapest check that the sentence is true. */
  for (const named of [
    "src/db/__live__/postgres.test.ts",
    "src/lib/__tests__/property-proposals.test.ts",
    "src/storage/__tests__/store-parity.test.ts",
  ]) {
    assert.ok(
      existsSync(named),
      `a sqlite-only declaration points at ${named}, which is not there`,
    );
    assert.equal(
      declaredSqliteOnly(readFileSync(named, "utf8")),
      undefined,
      `${named} is named as the Postgres coverage for a sqlite-only file, and `
      + "declares itself sqlite-only too — so the coverage it promises is not run",
    );
  }
});
