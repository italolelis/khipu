#!/usr/bin/env tsx
/**
 * A complete demo database, from nothing, in one command.
 *
 *   npm run seed:demo                       # into data/khipu.db, which must be empty
 *   KHIPU_DB=data/demo.db npm run seed:demo # beside a real database
 *   npm run seed:demo -- --offline          # skip the price sync
 *   npm run seed:demo -- --write-files dir  # also write the exports, to try the Import page by hand
 *
 * `--preflight` refuses a non-empty database, then `db:push` creates the schema
 * when the file does not exist yet (see package.json). This then creates one user, `demo@khipu.local`, and loads
 * eighteen months of an invented household through the Service Operations —
 * statements from five institutions, categories and rules, budgets,
 * subscriptions, two properties with their loans, employee equity, pensions,
 * goals and a retirement plan. `scripts/demo/load.ts` is the work and says what
 * is left out: whatever only the network or a model can produce.
 *
 * IT REFUSES ANY DATABASE THAT ALREADY HAS A USER. A demo household loaded beside
 * a real one would put invented accounts into a real net worth, and the only
 * clean way out of that is deleting rows by hand from somebody's finances. So
 * there is no `--force`: point `KHIPU_DB` at a new file instead.
 *
 * THE PRICES ARE REAL, AND THAT IS THE ONE NETWORK STEP. The ISINs are genuine so
 * that a sync can resolve them at openFIGI and price them at Yahoo, and until it
 * runs every position sits at cost and the retirement projection refuses — which
 * is exactly what the app says about any unpriced portfolio. Only instrument
 * identifiers leave the machine. `--offline` skips it; `npm run prices` later
 * does the same thing.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DEMO_EMAIL = "demo@khipu.local";
const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const writeAt = argv.indexOf("--write-files");
const database = process.env.KHIPU_DB ?? "data/khipu.db";
const today = new Date().toISOString().slice(0, 10);

const refuseNonEmpty = (users: number) => {
  console.error(
    `✗ ${database} already has ${users} user${users === 1 ? "" : "s"}. The demo loads only into an empty database,\n` +
    `  so it can never mix invented accounts into real ones. Use a new file instead:\n\n` +
    `    KHIPU_DB=data/demo.db npm run seed:demo\n` +
    `    KHIPU_DB=data/demo.db npm run dev\n`,
  );
  process.exit(1);
};

/* `--preflight` RUNS BEFORE `db:push` (package.json), because a demo command has no
   business migrating somebody's real database: refuse first, build the schema after.
   Everything that opens the database is imported DYNAMICALLY below this point —
   `@/db` opens `KHIPU_DB` at module evaluation (AGENTS.md § Persistence), so a
   static import would create the file before the question "is it there?" is asked. */
if (argv.includes("--preflight")) {
  if (process.env.DATABASE_ADAPTER === "postgres") {
    console.error("✗ On Postgres the schema comes from the migration chain: npm run migrate:pg, then tsx scripts/seed-demo.ts");
    process.exit(1);
  }
  if (!existsSync(database)) process.exit(0);
  const { countUsers } = await import("./_scope");
  /* ONLY "NO SUCH TABLE" COUNTS AS EMPTY — a file `db:push` has yet to give a schema.
     Any other failure (a lock, a corrupt file) refuses: failing open here would send
     `db:push` at a database nobody has shown to be empty. */
  const users = await countUsers().catch((e: unknown) => {
    if (e instanceof Error && /no such table/i.test(e.message)) return 0;
    console.error(`✗ Could not tell whether ${database} is empty: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  if (users > 0) refuseNonEmpty(users);
  process.exit(0);
}

const { countUsers, createUser, scriptScope, systemCtx } = await import("./_scope");
const { OperationRefused } = await import("@/services/operation");
const { syncPricesNow } = await import("@/services/prices");
const { loadDemo } = await import("./demo/load");
const { demoStatements } = await import("./demo/statements");

if (writeAt !== -1) {
  const dir = resolve(argv[writeAt + 1] ?? "");
  if (!argv[writeAt + 1]) { console.error("usage: npm run seed:demo -- --write-files <dir>"); process.exit(1); }
  mkdirSync(dir, { recursive: true });
  for (const f of demoStatements(today)) writeFileSync(join(dir, f.fileName), f.content);
  console.log(`✓ wrote the demo exports to ${dir}`);
}

// Asked again after the push: the preflight cannot see a user created in between.
const users = await countUsers();
if (users > 0) refuseNonEmpty(users);

await createUser(DEMO_EMAIL);
const { scope } = await scriptScope([]);
const ctx = systemCtx(scope);

console.log(`\nLoading the demo household into ${database}, anchored to ${today}\n`);
let summary;
try {
  summary = await loadDemo(ctx, { today, log: (l) => console.log(`  ${l}`) });
} catch (e) {
  if (!(e instanceof OperationRefused)) throw e;
  console.error(`\n✗ ${e.message}`);
  process.exit(1);
}
console.log("");
for (const i of summary.imported) console.log(`  ${i.message}`);

if (offline) {
  console.log("\n  Prices skipped (--offline). Positions read at cost until `npm run prices`.");
} else {
  console.log("\n  Pricing the securities (openFIGI and Yahoo; only identifiers are sent)…");
  try {
    const r = await syncPricesNow(ctx);
    console.log(`  ✓ ${JSON.stringify(r)}`);
  } catch (e) {
    console.log(`  ! The price sync did not finish: ${e instanceof Error ? e.message : String(e)}`);
    console.log("    Everything else is loaded. Run `npm run prices` once the network is reachable.");
  }
}

console.log(
  `\n✓ Demo ready. ${process.env.KHIPU_DB ? `KHIPU_DB=${process.env.KHIPU_DB} ` : ""}npm run dev, then open http://localhost:3000.\n` +
  `  Signed in as ${DEMO_EMAIL} when Auth0 is not configured. Every figure in it is invented.\n`,
);
process.exit(0);
