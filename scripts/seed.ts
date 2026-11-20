#!/usr/bin/env tsx
/**
 * Seed the SQLite database from a dashboard JSON file.
 *
 *   npm run seed                    # data/finances.json
 *   npm run seed -- path/to.json
 *
 * Idempotent: every insert is an upsert on a natural key, so running it twice
 * is a no-op rather than a duplication. Existing transactions are untouched —
 * this only carries over the aggregate view that predates the database.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createUser, scriptScope, systemCtx } from "./_scope";
import { OperationRefused } from "@/services/operation";
import { seedFromDashboardFile } from "@/services/imports";

/* Bootstrapping: `--create-user <email>` makes the first user, which is the
   only way to get a database that any other script can act on. It is the one
   thing here that is not an Operation: with no user there is nobody to act as. */
const argv = process.argv.slice(2);
const createAt = argv.indexOf("--create-user");
if (createAt !== -1) {
  const email = argv[createAt + 1];
  if (!email) { console.error("usage: npm run seed -- --create-user <email>"); process.exit(1); }
  const user = await createUser(email);
  console.log(user.created ? `✓ created user: ${user.id}  ${email}` : `user already exists: ${user.id}  ${email}`);
  argv.splice(createAt, 2);
  if (!argv.length) process.exit(0);
}

const { scope, rest } = await scriptScope(argv);
const file = resolve(rest[0] ?? "data/finances.json");
if (!existsSync(file)) {
  console.error(`✗ not found: ${file}`);
  process.exit(1);
}

let counts: Record<string, number>;
try {
  ({ counts } = await seedFromDashboardFile(systemCtx(scope), {
    raw: JSON.parse(readFileSync(file, "utf8")), fileName: file.split("/").pop()!,
  }));
} catch (e) {
  if (!(e instanceof OperationRefused)) throw e;
  console.error(`✗ ${e.message}`);
  process.exit(1);
}

console.log(`\n✓ seeded ${process.env.KHIPU_DB ?? "data/khipu.db"} from ${file.split("/").pop()}`);
for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(12)} ${v}`);
console.log(
  `\n  Periods are marked source="manual" — they came from PDFs and have no\n` +
  `  transaction detail. Months imported from an API will be source="derived".\n`,
);
