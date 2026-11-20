#!/usr/bin/env tsx
/**
 * Move the existing SQLite history into Postgres, once, and prove it.
 *
 *   npm run migrate:data                     # copy, advance sequences, verify
 *   npm run migrate:data -- --source path    # from a copy rather than the default
 *   npm run migrate:data -- --sequences      # advance the sequences only
 *   npm run migrate:data -- --dry-run        # what it would copy, touching nothing
 *
 * The Postgres it writes to comes from the environment, exactly as
 * `migrate:pg` does — `.env.example` has the block to paste into `.env.local`.
 * The schema must already be there: run `npm run migrate:pg` first.
 *
 * THE SOURCE IS OPENED READ-ONLY, AND THAT IS THE WHOLE SAFETY ARGUMENT.
 * `data/khipu.db` is one person's entire financial history and this script has
 * no reason to write a byte of it. `AGENTS.md` § "Before you finish" draws the
 * line in those terms — reading the real database is fine, writing to it to
 * see what happens is not — so the handle is `{ readonly: true }` and the
 * `VACUUM INTO`-a-copy-first rule, which is about backing up before a WRITE,
 * does not apply to a reader. A scratch copy would also have been a worse
 * rehearsal: it is the real file's contents that have the 9 out-of-order
 * category rows and the sequence sitting above every id it has discarded.
 *
 * IT DOES NOT IMPORT `@/db`. That module opens `KHIPU_DB` at MODULE
 * EVALUATION and keeps the connection, so a static import here would open the
 * real database read-write before the first line of this file ran.
 * `AGENTS.md` § Persistence records a script that acquired such an import
 * while being tidied and wrote to the live financial database twice before
 * anyone noticed.
 *
 * A SECOND RUN AGAINST A POPULATED TARGET REFUSES, and it refuses rather than
 * producing an identical result. The acceptance criterion allows either. The
 * two ways to be idempotent both had to invent something: truncating first
 * means a script whose normal operation is to empty a populated Postgres,
 * which is the accident this whole exercise exists to avoid; upserting means a
 * conflict target per table, and on tables with no natural key it would
 * silently merge two different histories into one. Refusing needs no such
 * invention, and the reset it asks for — drop and recreate the database — is a
 * thing the operator does deliberately and can see.
 *
 * IT VERIFIES ITSELF BEFORE EXITING 0. A copy that reports success without
 * counting is the exact shape of the incident in `AGENTS.md` § "Schema
 * changes": `drizzle-kit push --force` printed "Changes applied", exited 0, and
 * had deleted every transaction.
 */
import { config as dotenv } from "dotenv";
import Database from "better-sqlite3";
import {
  advanceSequences,
  copyRows,
  copyableTables,
  populatedTargetTables,
  reportableError,
  resolveSequences,
  sequencePlans,
  sourceCounts,
  targetTables,
  DataCopyError,
  EXPECTED_SEQUENCES,
} from "../src/db/copy";
import { DEFAULT_SQLITE_PATH, resolveDatabaseConfig } from "../src/db/config";
import { currentVersion, migrationsIn, pgDriver } from "../src/db/migrate";
import { describePostgresTarget, endPostgresPool, withPostgresClient } from "../src/db/pg";
import { describeVerification, verificationFailed, verifyMigration } from "../src/db/verify";

// .env.local, not .env — that is where .gitignore keeps machine configuration.
dotenv({ path: ".env.local", quiet: true });

const CHAIN = "migrations/postgres";

const args = process.argv.slice(2);
const sequencesOnly = args.includes("--sequences");
const dryRun = args.includes("--dry-run");
const sourceIndex = args.indexOf("--source");
const sourcePath = sourceIndex === -1
  ? process.env.KHIPU_DB ?? DEFAULT_SQLITE_PATH
  : args[sourceIndex + 1];

if (sourceIndex !== -1 && !sourcePath) {
  console.error("--source needs a path to a SQLite file");
  process.exit(1);
}

const dbConfig = resolveDatabaseConfig();
if (dbConfig.adapter !== "postgres") {
  console.error(
    "migrate:data needs DATABASE_ADAPTER=postgres. It reads SQLite and writes Postgres,\n"
    + "so the Postgres half has to be configured; the SQLite half is --source, KHIPU_DB,\n"
    + `or ${DEFAULT_SQLITE_PATH}.`,
  );
  process.exit(1);
}

/* Read-only, and it is the first thing this file does. */
const source = new Database(sourcePath!, { readonly: true });

/** Reported so a run against a scratch copy is never mistaken for the real one. */
console.log(`source   sqlite at ${sourcePath} (read-only)`);
console.log(`target   postgres at ${describePostgresTarget(dbConfig.connection)}`);

const tables = copyableTables(source);
const plans = sequencePlans(source);

/* THE COUNT IS CHECKED FROM OUTSIDE THE AGREEMENT. `sequencePlans` is the only
   thing that decides which tables have sequences, and the copier and the
   verifier both ask it — so a plan that silently dropped a table would be set
   and checked identically, and the verifier would report 24 of 24 correct.
   Nothing inside that agreement can notice. */
if (plans.length !== EXPECTED_SEQUENCES) {
  console.error(
    `the source declares ${plans.length} autoincrement sequences and this build expects `
    + `${EXPECTED_SEQUENCES}. Either the source is not this application's schema, or a `
    + "migration changed the count and EXPECTED_SEQUENCES in src/db/copy.ts was not "
    + "changed with it. Refusing, because the verifier cannot notice a sequence that "
    + "was never planned for.",
  );
  source.close();
  process.exit(1);
}
const counts = sourceCounts(source, tables);
const totalRows = [...counts.values()].reduce((a, b) => a + b, 0);

console.log(
  `         ${tables.length} tables, ${totalRows} rows, ${plans.length} sequences`,
);

/* THE 23-VERSUS-25 DISCREPANCY, SAID OUT LOUD ON EVERY RUN. ADR-0004 and the
   ticket both say 25 sequences, and `sqlite_sequence` in the real database has
   23 rows — SQLite writes one on a table's first insert, so a table that has
   never held a row has no entry. Printing the two numbers and naming the
   tables is what stops the next reader assuming the missing two were an
   oversight rather than a decision. */
const noRecord = plans.filter((p) => p.issued === undefined);
const recordedZero = plans.filter((p) => p.issued !== undefined && p.issued < 1);
const advancing = plans.length - noRecord.length - recordedZero.length;
console.log(
  `         ${advancing} of ${plans.length} sequences advance to a recorded value`,
);
/* THE TWO WAYS A SEQUENCE HAS NOTHING TO ADVANCE TO ARE REPORTED SEPARATELY,
   because they look identical afterwards and arrived for different reasons.
   No record at all means the table has never held a row — SQLite writes to
   `sqlite_sequence` on a table's FIRST insert — and that is the 23-versus-25
   difference between this output and what ADR-0004 and the ticket both say. A
   recorded zero is a table that WAS written to and whose counter is
   nevertheless at the bottom. Both end at the sequence's own start, and
   `setval(seq, 0)` cannot express it because a sequence's domain begins at 1. */
if (noRecord.length > 0) {
  console.log(
    `         ${noRecord.length} have no sqlite_sequence row and start fresh `
    + `(${noRecord.map((p) => p.table).join(", ")})`,
  );
}
if (recordedZero.length > 0) {
  console.log(
    `         ${recordedZero.length} record 0, which means the same thing `
    + `(${recordedZero.map((p) => p.table).join(", ")})`,
  );
}

if (dryRun) {
  console.log("\n--dry-run: nothing was written. Tables would be copied in this order:");
  for (const table of tables) console.log(`  ${table} (${counts.get(table)} rows)`);
  source.close();
  process.exit(0);
}

const started = Date.now();
let failed = false;

try {
  await withPostgresClient(async (client) => {
    /* THE SCHEMA HAS TO BE AT THE TOP OF THE CHAIN FIRST. Copying into a
       half-built schema fails on a missing table part way through, and the
       error names a table rather than the reason — which sends the reader
       looking for a bug in the copier instead of running `migrate:pg`. A
       DIRTY version is refused for the same reason: nobody knows what is
       there. */
    const at = await currentVersion(pgDriver(client));
    const top = migrationsIn(CHAIN).at(-1)!.version;
    if (!at || at.version !== top || at.dirty) {
      const where = at ? `version ${at.version}${at.dirty ? " (DIRTY)" : ""}` : "nothing applied";
      throw new DataCopyError(
        `the target is at ${where} and the chain tops out at ${top}. `
        + "Run `npm run migrate:pg` first — a copy into a half-built schema fails on a "
        + "missing table part way through and reports it as a copier bug.",
      );
    }

    const resolved = await resolveSequences(client, plans);

    if (!sequencesOnly) {
      /* THE UNION, so a table that exists only in the target is evidence too.
         Scoped to the source's list, a populated table Postgres has and
         SQLite does not would not have blocked the copy — and it is exactly
         the shape of a target somebody has already been using. */
      const inTarget = await targetTables(client);
      const everyTable = [...new Set([...tables, ...inTarget])].sort();
      const populated = await populatedTargetTables(client, everyTable);
      if (populated.length > 0) {
        /* THE LARGEST FEW AND A TOTAL, not all 30. The refusal's job is to
           establish that the target is not empty and then get out of the way;
           a 30-line inventory buries the two sentences that say what to do
           next, which is the only part the reader needs. */
        const worst = [...populated].sort((a, b) => b.rows - a.rows);
        const shown = worst.slice(0, 5);
        const rest = worst.length - shown.length;
        throw new DataCopyError(
          `the target already holds rows in ${populated.length} of its ${everyTable.length} `
          + "tables, so either this migration has already run or something else is "
          + "using this database:\n"
          + shown.map((p) => `  ${p.table}: ${p.rows} rows`).join("\n")
          + (rest > 0 ? `\n  and ${rest} more` : "")
          + "\nRefusing rather than copying again. The copy is one transaction, so a "
          + "populated target means it SUCCEEDED — it cannot be the wreckage of a "
          + "half-finished run.\nTo redo it, drop and recreate the database, then "
          + "`npm run migrate:pg`. To repair only the sequences after a run that died "
          + "between the commit and the setvals, use `--sequences`.",
        );
      }

      console.log("\ncopying");
      const result = await copyRows(source, client, tables, {
        onTable: (table, rows) => {
          // Only the empty ones are worth a line each at 42 tables; the rest
          // would bury the two that matter.
          if (rows > 0) console.log(`  ${table.padEnd(32)} ${rows}`);
        },
      });
      console.log(
        `  ${result.tables.length} tables, ${result.totalRows} rows, `
        + `${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    }

    /* AFTER THE COMMIT, NEVER INSIDE IT. A sequence is non-transactional:
       `setval` is not undone by a rollback, so putting it in the copy's
       transaction would be a false claim of atomicity. */
    const advances = await advanceSequences(client, resolved);
    const moved = advances.filter((a) => a.raised);
    const raised = advances.filter((a) => a.raisedByLiveRows);
    console.log(
      `\n${advances.length} sequences checked, ${moved.length} raised`
      + `${moved.length === advances.length ? "" : " — the rest were already high enough"}`,
    );
    if (raised.length > 0) {
      /* THE TARGET HAD IDS ABOVE THE SOURCE'S, which is only possible if
         something has written to this Postgres since the copy. On a repair run
         that is the normal case and the reason the value is a floor; on a
         fresh migration it means the target was not as empty as it looked, and
         either way it is worth reading rather than passing silently. */
      console.log(
        `         ${raised.length} were raised by rows already in the target rather than by `
        + `the source's record (${raised.map((a) => a.table).join(", ")})`,
      );
    }

    console.log("\nverifying");
    const report = await verifyMigration(source, client, tables, resolved, { probe: true });
    for (const line of describeVerification(report)) console.log(`  ${line}`);

    if (verificationFailed(report)) {
      failed = true;
      console.error(
        "\nVERIFICATION FAILED. The rows are committed and the sequences are set; what is "
        + "above is what disagrees. Do not run another write hoping to fix it.",
      );
    }
  }, dbConfig);
} catch (err) {
  failed = true;
  /* `reportableError` AND NEVER THE ERROR ITSELF. A failed INSERT carries the
     offending row in `err.detail` — `Failing row contains (...)`, every column
     — and on these tables that is a balance, a counterparty or an encrypted
     credential. `console.error(err)` here would put one in a log. */
  console.error(`\n${reportableError(err)}`);
} finally {
  source.close();
  /* Or the process hangs: the pool keeps its idle connections, and an idle
     connection is an open socket Node counts as work outstanding. */
  await endPostgresPool();
}

if (failed) process.exit(1);
console.log(`\ndone in ${((Date.now() - started) / 1000).toFixed(1)}s`);
