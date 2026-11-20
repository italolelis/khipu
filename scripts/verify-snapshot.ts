#!/usr/bin/env tsx
/**
 * Prove a restored Postgres holds what the one it was snapshotted from holds.
 *
 *   npm run verify:snapshot -- --source khipu --restore khipu_restored
 *
 * Both names are databases on the server the environment names (the variables
 * `migrate:pg` reads, in the decomposed form). It compares row counts per
 * table, in both directions, and every sequence's next id — the two things a
 * restore can get silently wrong. Exits non-zero on any disagreement.
 *
 * IT READS COUNTS AND IDS, NEVER A ROW, AND WRITES NOTHING. It does not call
 * `nextval` (`verify:data --read-only` makes the same choice). It is also the
 * check to run after any risky change: snapshot first, change, then compare
 * the live database against a restore of the snapshot.
 */
import { config as dotenv } from "dotenv";
import { resolveDatabaseConfig } from "../src/db/config";
import { endPostgresPool, withPostgresClient } from "../src/db/pg";
import { compareSnapshots, snapshotFacts } from "../src/db/verify";

dotenv({ path: ".env.local", quiet: true });

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const source = flag("--source");
const restore = flag("--restore");
if (!source || !restore) {
  console.error("usage: npm run verify:snapshot -- --source <database> --restore <database>");
  process.exit(1);
}
/* DATABASE_NAME only exists in the decomposed form. A DSN names its database
   inside a string that carries the password, and rewriting that string is the
   kind of cleverness the resolver exists to refuse. */
if (process.env.DATABASE_DSN) {
  console.error("verify:snapshot needs the decomposed DATABASE_HOST/_NAME/... form, not DATABASE_DSN.");
  process.exit(1);
}

async function factsOf(database: string) {
  const config = resolveDatabaseConfig({ ...process.env, DATABASE_NAME: database });
  try {
    return await withPostgresClient(snapshotFacts, config);
  } finally {
    // The pool is a singleton; the second database needs a fresh one.
    await endPostgresPool();
  }
}

let problems: string[];
try {
  const a = await factsOf(source);
  const b = await factsOf(restore);
  console.log(`source   ${source}: ${a.counts.size} tables, ${a.sequences.length} sequences`);
  console.log(`restore  ${restore}: ${b.counts.size} tables, ${b.sequences.length} sequences`);
  problems = compareSnapshots(a, b);
} catch (err) {
  // The message only: a Postgres error's `detail` can carry a failing row.
  console.error((err as Error).message);
  process.exit(1);
}
if (problems.length > 0) {
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nVERIFICATION FAILED — the restore does not match the source.");
  process.exit(1);
}
console.log("\nverified: every table and every sequence agrees.");
