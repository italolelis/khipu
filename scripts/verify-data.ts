#!/usr/bin/env tsx
/**
 * Prove a migrated Postgres holds the history the SQLite file holds.
 *
 *   npm run verify:data                    # counts, sequences, foreign keys, and a probe
 *   npm run verify:data -- --source path   # against a copy rather than the default
 *   npm run verify:data -- --read-only     # no `nextval`; the arithmetic only
 *
 * WHY THIS IS ITS OWN COMMAND WHEN `migrate:data` ALREADY RUNS IT. Because the
 * question outlives the run. "Is the production database actually complete" is
 * asked by somebody who did not perform the migration, on a different machine,
 * possibly weeks later — and an answer available only as the tail of the
 * output of a command that cannot be run again is no answer at all. The
 * acceptance criterion asks for exactly this: runnable standalone, against an
 * already-migrated database.
 *
 * IT WRITES NOTHING TO EITHER DATABASE EXCEPT 25 SEQUENCE BUMPS. The SQLite
 * handle is read-only. On the Postgres side the only write is `nextval`, which
 * is the acceptance criterion "a write succeeds immediately after migration,
 * into each table that has a sequence" — see `probeNextIds` for why an id
 * taken from the sequence is that proof and 25 fabricated rows are not.
 * `--read-only` drops it for anybody who wants the arithmetic alone.
 *
 * IT EXITS NON-ZERO ON ANY DISAGREEMENT, because the only reason this exists
 * is to be run by something that checks. `AGENTS.md` § "Schema changes" rule 4
 * is the whole design: not "check the app looks fine" but `SELECT COUNT(*)`
 * per table, compared programmatically, because the failure mode is silent by
 * nature — the command succeeds, the schema is right, and the data is gone.
 */
import { config as dotenv } from "dotenv";
import Database from "better-sqlite3";
import {
  copyableTables,
  reportableError,
  resolveSequences,
  sequencePlans,
  EXPECTED_SEQUENCES,
} from "../src/db/copy";
import { DEFAULT_SQLITE_PATH, resolveDatabaseConfig } from "../src/db/config";
import { describePostgresTarget, endPostgresPool, withPostgresClient } from "../src/db/pg";
import { describeVerification, verificationFailed, verifyMigration } from "../src/db/verify";

dotenv({ path: ".env.local", quiet: true });

const args = process.argv.slice(2);
const readOnly = args.includes("--read-only");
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
    "verify:data needs DATABASE_ADAPTER=postgres. It compares a SQLite file against a\n"
    + "Postgres, so the Postgres half has to be configured.",
  );
  process.exit(1);
}

const source = new Database(sourcePath!, { readonly: true });

console.log(`source   sqlite at ${sourcePath} (read-only)`);
console.log(`target   postgres at ${describePostgresTarget(dbConfig.connection)}`);

let failed = false;
try {
  const tables = copyableTables(source);
  const plans = sequencePlans(source);
  /* Checked here as well as in `migrate:data`, because this is the command
     that gets run against a database somebody else migrated — and a verifier
     that silently checks 24 sequences reports a clean bill of health on 25. */
  if (plans.length !== EXPECTED_SEQUENCES) {
    throw new Error(
      `the source declares ${plans.length} autoincrement sequences and this build expects `
      + `${EXPECTED_SEQUENCES}, so this verification would not cover all of them.`,
    );
  }

  await withPostgresClient(async (client) => {
    const resolved = await resolveSequences(client, plans);
    const report = await verifyMigration(source, client, tables, resolved, { probe: !readOnly });

    for (const line of describeVerification(report)) console.log(line);
    if (readOnly) {
      console.log("--read-only: no id was taken from any sequence, so no write was proven");
    }
    failed = verificationFailed(report);
  }, dbConfig);
} catch (err) {
  failed = true;
  /* `reportableError`, never the error itself: `err.detail` on a Postgres
     error is where `Failing row contains (...)` lives, and on these tables
     that is somebody's finances. */
  console.error(`\n${reportableError(err)}`);
} finally {
  source.close();
  await endPostgresPool();
}

if (failed) {
  console.error("\nVERIFICATION FAILED — the two databases do not agree.");
  process.exit(1);
}
console.log("\nverified.");
