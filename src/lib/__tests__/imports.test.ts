import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { encodeWarnings } from "@/lib/sources/warnings";
import { importReading, needChecking } from "@/lib/imports";

/* ---------------------------------------------------------------------------
   What the Import route reports, and about which set.

   THE FIGURE IS THE WHOLE RISK HERE. It is a count of Statements, and the table
   it counts holds a row per RUN — an API sync writes one too. Counting those
   would put a connected broker's overnight sync behind the word Statement, which
   is a file the reader exported themselves, and the route would report imports
   nobody performed.

   AND THE OTHER HALF IS THAT THE HISTORY MUST STILL SHOW THEM. The figure and
   the table deliberately describe different sets, so both directions are
   asserted: a sync must not be counted, and it must not be hidden either —
   dropping it would delete the only durable record of what it warned about.

   khipu-private#147 (jobs lane): EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It used to build its rows with the SQLite
   query builder off `@/db` directly, so `npm run test:pg` could not get past
   the first line, and `scripts/pg-pending.txt` listed it for that reason. Not
   one assertion below is changed; only where the rows come from. `run()`
   below now names an explicit `ranAt` on every call — `NewImport.ranAt`
   argues why the port accepts one at all: this file is the reason.
--------------------------------------------------------------------------- */

const USER = "imp70000-1234-4234-8234-dddddddddddd";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "imports@example.invalid" });

/** A user who imports nothing, so the first-run case is a fixture and not a mood. */
const EMPTY_USER = "imp79999-5678-4678-8678-eeeeeeeeeeee";
await scopeFor(EMPTY_USER).store.users.ensure({ email: "imports-empty@example.invalid" });

const run = (over: Partial<{
  fileName: string | null; source: string; ranAt: number;
  warnings: string | null;
}> = {}) =>
  scope.store.imports.record({
    source: "ing", fileName: "umsatz.csv", rowsInserted: 12,
    ranAt: 1_700_000_000, note: "0 internal, 3 uncategorised",
    ...over,
  });

test("A FIRST RUN READS AS ZERO WITH A REASON, NEVER AS A WITHHELD DASH", async () => {
  /* Nothing here is unknown: the answer is none, and "0 · none yet" is a true
     statement about it. The same argument `NoData` makes — a dash is the mark
     for a figure that cannot be computed, and this one can. */
  const reading = await importReading(scopeFor(EMPTY_USER));

  assert.equal(reading.statements, 0);
  assert.equal(reading.lastStatement, null);
  assert.deepEqual(reading.runs, []);
  assert.equal(reading.needChecking, 0);
});

test("A SYNC IS NOT A STATEMENT, and the count says so", async () => {
  await run({ fileName: "ing-january.csv", ranAt: 1_700_000_100 });
  await run({ fileName: "ing-february.csv", ranAt: 1_700_000_200 });
  // No file name: this is what `lib/sources/run.ts` writes when a Connection
  // fetches on its own. Nobody exported anything.
  await run({ fileName: null, source: "trading212", ranAt: 1_700_000_300 });

  const reading = await importReading(scope);

  assert.equal(reading.statements, 2, "a connected source's sync was counted as a Statement");
  assert.equal(reading.lastStatement, 1_700_000_200,
    "the date under the figure came from a run the figure does not count");
  assert.equal(reading.runs.length, 3,
    "the sync is missing from the history, which is the only record of what it said");
});

test("the history is newest first, because that is the run a reader just performed", async () => {
  const reading = await importReading(scope);
  const dates = reading.runs.map((r) => r.ranAt);

  assert.deepEqual(dates, [...dates].sort((a, b) => b - a));
});

test("A WARNING GRADED `check` IS COUNTED AND A ROUTINE ONE IS NOT", async () => {
  /* The tile exists because the settings rail's hint did: "12 · 3 to check", and
     the second number was the only one anybody would click for. Counting every
     warning instead would report the row census and the reconstruction note as
     things to look at, which is the burial this grading exists to prevent. */
  const before = (await importReading(scope)).needChecking;

  await run({
    fileName: "tr-export.csv", source: "traderepublic", ranAt: 1_700_000_400,
    warnings: encodeWarnings([
      { text: "Unrecognised types: TAX_EXCHANGE (2×) — imported but not classified.", grade: "check" },
      { text: "412 rows read.", grade: "routine" },
    ]),
  });

  const reading = await importReading(scope);
  assert.equal(reading.needChecking, before + 1);

  const row = reading.runs.find((r) => r.fileName === "tr-export.csv")!;
  assert.equal(row.warnings.length, 2, "the routine warning is still a record and still readable");
});

test("a warnings column that cannot be parsed loses the warnings, not the route", async () => {
  /* Written by an older or newer shape of the module. `readWarnings` drops what
     it cannot read; the alternative is one malformed row taking the whole
     reading — and therefore the upload — down with it. */
  await run({ fileName: "corrupt.csv", ranAt: 1_700_000_500, warnings: "{not json" });

  const reading = await importReading(scope);
  const row = reading.runs.find((r) => r.fileName === "corrupt.csv")!;

  assert.deepEqual(row.warnings, []);
  assert.equal(reading.statements > 0, true);
});

test("one reader's imports are invisible to another, figure and history alike", async () => {
  /* The figure is a genuine aggregate rather than a filtered list, which is
     exactly the shape that forgets its scope — forgetting it here would
     report somebody else's uploads as yours. */
  const other = await importReading(scopeFor(EMPTY_USER));

  assert.equal(other.statements, 0);
  assert.deepEqual(other.runs, []);
});

test("WORTH CHECKING COUNTS WHAT IS WRONG NOW, not how often it has been said", () => {
  /* The count summed every warning across the last fifty runs. A standing
     problem — Trading 212's key lacking the account scope — is raised again on
     every sync, so it was counted once per sync: twenty-nine "warnings" that
     were three issues, synced often. Only the latest run of each source says
     what is wrong now; an older run's warning has either been repeated since or
     has gone away. */
  const check = (text: string) => [{ text, grade: "check" as const }];
  const n = needChecking([
    { source: "trading212", ranAt: 300, warnings: check("Cash balance not readable") },
    { source: "trading212", ranAt: 200, warnings: check("Cash balance not readable") },
    { source: "trading212", ranAt: 100, warnings: check("Cash balance not readable") },
    { source: "kraken", ranAt: 250, warnings: check("staking") },
    { source: "kraken", ranAt: 150, warnings: [...check("staking"), ...check("an old problem since fixed")] },
    { source: "ing", ranAt: 50, warnings: [{ text: "412 rows read.", grade: "routine" }] },
  ]);
  assert.equal(n, 2, "a standing warning was counted once per run, or a fixed one still counted");
});

test("WORTH CHECKING KEEPS THE LATEST RUN OF EACH STATEMENT KIND, not of each source", () => {
  /* One source can take two kinds of Statement: Degiro's Account Statement and
     its Transactions Statement are separate files with separate warnings. Keyed
     on the source alone, uploading the Transactions file after the Account file
     made the Account file's warnings vanish from the tile. Within one kind the
     rule is unchanged: only the latest run says what is wrong now. */
  const check = (text: string) => [{ text, grade: "check" as const }];
  const n = needChecking([
    { source: "degiro", ranAt: 300, fileName: "Transactions.csv", warnings: check("a split looked odd") },
    { source: "degiro", ranAt: 200, fileName: "Account.csv", warnings: check("a reversed payment") },
    // An older upload of the same kind: superseded, whatever it said.
    { source: "degiro", ranAt: 100, fileName: "Account (1).csv", warnings: check("an old problem") },
  ]);
  assert.equal(n, 2, "the Account Statement's warning was hidden by the later Transactions upload");
});

test("A RE-EXPORT OF THE SAME STATEMENT UNDER A DATED NAME SUPERSEDES THE LAST, and a sync stays its own kind", () => {
  const check = (text: string) => [{ text, grade: "check" as const }];
  const n = needChecking([
    { source: "ing", ranAt: 300, fileName: "Umsatzanzeige_DE89370400440532013000_20260726.csv", warnings: check("x") },
    { source: "ing", ranAt: 200, fileName: "Umsatzanzeige_DE89370400440532013000_20260626.csv", warnings: check("x") },
    // No file name: an API sync, which is a kind of its own and is superseded only by another sync.
    { source: "ing", ranAt: 250, fileName: null, warnings: check("sync problem") },
  ]);
  assert.equal(n, 2);
});
