#!/usr/bin/env tsx
/**
 * Pull the FULL history from an API source, ignoring the routine sync window.
 *
 *   npm run backfill -- trading212
 *
 * There is now a range selector on the source card in Settings that does the
 * same thing, so reach for this only when you would rather not hold a browser
 * tab open — a full Trading 212 walk is minutes, and a terminal survives a
 * laptop lid closing in a way a server action does not.
 *
 * It began as a script rather than a button because it is deliberately slow:
 * Trading 212 caps dividend history at 6 requests a minute and offers no date
 * filter, so a complete walk is minutes of waiting. A routine sync only asks
 * for the last 90 days and costs one request; the deep pull is a one-off, and
 * everything it imports is idempotent, so re-running it is safe.
 */
import { scriptScope, systemCtx } from "./_scope";
import { listSourceAdapters, pullSourceNow } from "@/services/sources";
import { OperationRefused } from "@/services/operation";

const { scope, rest } = await scriptScope();
const ctx = systemCtx(scope);
const sourceId = rest[0];
if (!sourceId) {
  console.error("usage: npm run backfill -- [--user <id|email>] <sourceId>   e.g. trading212");
  process.exit(1);
}

const adapter = (await listSourceAdapters(ctx)).find((a) => a.id === sourceId);
if (!adapter || adapter.kind !== "api") {
  console.error(`${sourceId} is not an API source.`);
  process.exit(1);
}

console.log(`Backfilling ${adapter.name} — this can take several minutes.`);
const started = Date.now();
let pulled;
try {
  // No `since`: every adapter reads its absence as "walk the whole history".
  pulled = await pullSourceNow(ctx, { sourceId });
} catch (e) {
  if (!(e instanceof OperationRefused)) throw e;
  console.error(`${sourceId} is not connected. Configure it in Settings first.`);
  process.exit(1);
}
console.log(
  `fetched and filed in ${Math.round((Date.now() - started) / 1000)}s — ` +
  `${pulled.fetched.accounts} accounts, ${pulled.fetched.transactions} transactions, ` +
  `${pulled.fetched.holdings} holdings`,
);

const sum = pulled.summary;
console.log(
  `✓ ${sum.inserted} new · ${sum.existing} already present · ` +
  `${sum.internal} internal · ${sum.uncategorised} uncategorised`,
);
for (const w of sum.warnings) console.log(`  ! ${w}`);
