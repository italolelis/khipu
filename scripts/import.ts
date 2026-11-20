#!/usr/bin/env tsx
/**
 * CLI face of the same importer the UI uses. One code path, two entry points.
 *
 *   npm run import -- bunq                 # last 90 days
 *   npm run import -- bunq 2026-01-01      # backfill from a date
 *   npm run import -- --list
 */
import "dotenv/config";
import { scriptScope, systemCtx } from "./_scope";
import { listSourceAdapters, pullSourceNow } from "@/services/sources";
import { OperationRefused } from "@/services/operation";

const { scope, rest: args } = await scriptScope();
const ctx = systemCtx(scope);
const adapters = await listSourceAdapters(ctx);
if (args.includes("--list") || !args[0]) {
  console.log("\n  adapters:");
  for (const a of adapters) console.log(`    ${a.id.padEnd(14)} ${a.kind.padEnd(4)} ${a.name}`);
  console.log("\n  usage: npm run import -- [--user <id|email>] <id> [YYYY-MM-DD]\n");
  process.exit(0);
}

const [id, sinceArg] = args;
const adapter = adapters.find((a) => a.id === id);
if (!adapter || adapter.kind !== "api") {
  console.error(`✗ no API adapter "${id}". Try --list.`);
  process.exit(1);
}

const since = sinceArg ?? new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10);

let pulled;
try {
  pulled = await pullSourceNow(ctx, {
    sourceId: id!, since,
    fallbackCredentials: process.env.BUNQ_API_KEY && id === "bunq"
      ? { apiKey: process.env.BUNQ_API_KEY, ownIbans: process.env.OWN_IBANS ?? "" }
      : undefined,
  });
} catch (e) {
  if (!(e instanceof OperationRefused)) throw e;
  console.error(`\n✗ ${adapter.name} is not connected.\n  Connect it at http://localhost:3000/settings\n`);
  process.exit(1);
}
const sum = pulled.summary;
console.log(`\n✓ ${adapter.name} — from ${since}`);
console.log(`  ${sum.accounts} accounts · ${sum.inserted} new · ${sum.existing} already present`);
console.log(`  ${sum.internal} internal (netted out) · ${sum.uncategorised} uncategorised`);
for (const w of sum.warnings) console.log(`  ⚠ ${w}`);
if (sum.unknown.length) {
  console.log(`\n  Top uncategorised — worth a rule each:\n`);
  for (const u of sum.unknown) {
    console.log(`    €${u.total.toFixed(2).padStart(9)}  ${String(u.count).padStart(3)}×  ${u.label}`);
  }
  console.log(`\n    npm run rules -- add "<pattern>" "<Category>" <bucket>\n`);
} else console.log();
