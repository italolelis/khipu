#!/usr/bin/env tsx
/**
 * Does a coin actually price, against the real exchange and the real database?
 *
 *   npm run crypto:check        # both halves, against a throwaway copy
 *
 * TWO CLAIMS THIS FEATURE RESTS ON THAT NO FIXTURE CAN SETTLE.
 *
 * 1. A COIN TRADES EVERY DAY. Every other holding in this app stops at the
 *    weekend, and enough of the machinery is built around that to be worth
 *    checking rather than repeating: the price-freshness rule counts weekdays,
 *    and the volatility annualisation used to assume a trading year. A fixture
 *    that invents Saturday closes proves only that the fixture invents them, so
 *    this asks Binance.
 *
 * 2. THE OWNER'S OWN COIN PRICES. The unit tests stub the exchange and seed the
 *    holding; neither has ever met the row the import actually wrote. What is
 *    checked here is the end of the chain — a market value, a gain, and a value
 *    curve that starts where the pair's history starts.
 *
 * WRITES ONLY TO A COPY. `VACUUM INTO`, never `cp`: the database runs in WAL
 * mode and a plain copy silently leaves recent writes behind. Reading the real
 * database is fine; running a sync against it to see what happens is not, and
 * this script is exactly the kind of thing that rule was written about.
 *
 * NOTHING THAT REACHES `@/db` MAY BE IMPORTED STATICALLY, AND THAT IS NOT A
 * STYLE NOTE. `@/db` opens `KHIPU_DB` at MODULE EVALUATION and keeps the one
 * connection, so a static import — of `./_scope`, of anything under `lib/` that
 * touches the database — is hoisted above every statement here and opens the
 * REAL database before line one runs. Adding `import { takeUserArg } from
 * "./_scope"` did exactly that and this script synced prices into the owner's
 * live database twice. Nothing was lost, because a price sync only ever adds
 * closes and revalues, but it was not asked for and it was not noticed.
 *
 * Hence the shape below: the copy is made and `KHIPU_DB` is repointed FIRST,
 * before any dynamic import, and `assertPointedAtTheCopy` refuses to go on if
 * the connection came up anywhere else. A rule this easy to break by accident
 * needs an assertion, not a comment.
 */
import Database from "better-sqlite3";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = process.env.KHIPU_DB ?? "./data/khipu.db";
const COPY = ".tmp/crypto-check.db";
const haveDatabase = existsSync(SOURCE);

/* FIRST STATEMENT, BEFORE ANY DYNAMIC IMPORT. Set even when there is no source
   database to copy, so that a later import cannot fall back to the default
   path and CREATE an empty one where the real database belongs. */
mkdirSync(".tmp", { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) rmSync(`${COPY}${suffix}`, { force: true });
process.env.KHIPU_DB = COPY;

if (haveDatabase) {
  /* IN PROCESS, LIKE `scripts/db-push.ts`, rather than shelling out to a
     sqlite3 binary that may not be installed and would take the path
     unescaped. Transactional, WAL-aware, single file — everything `cp` is not. */
  const source = new Database(SOURCE, { readonly: true });
  source.exec(`VACUUM INTO '${COPY.replace(/'/g, "''")}'`);
  source.close();
}

/** Refuse to run a sync anywhere but the throwaway. See the header. */
function assertPointedAtTheCopy(filename: string): void {
  if (realpathSync(filename) === realpathSync(COPY)) return;
  throw new Error(
    `Refusing to sync: the database connection opened ${filename}, not ${resolve(COPY)}.\n`
    + "Something imported @/db before this script repointed KHIPU_DB — check for a\n"
    + "static import of ./_scope or of anything under src/lib that reaches the database.",
  );
}

const { takeUserArg } = await import("./_scope");
/* `--user` is stripped here and handed back to `scriptScope` below, because a
   script that reads `argv[0]` directly reads `--user` as a coin ticker. */
const { rest: argv } = takeUserArg(process.argv.slice(2));

/* --- 1. The exchange, live ------------------------------------------------- */

const { binanceProvider } = await import("@/lib/prices/binance");

const FROM = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
const coin = argv[0] ?? "BTC";

const pair = await binanceProvider.resolve({ hints: [coin], preferCurrency: "EUR" });
if (!pair) {
  console.error(`✗ ${coin} does not resolve at Binance — nothing further to check.`);
  process.exit(1);
}
console.log(`\n  ${coin} → ${pair.symbol}, quoted in ${pair.currency}\n`);

const candles = await binanceProvider.history(pair.symbol, FROM);
if (!candles.length) {
  console.error(`✗ ${pair.symbol} resolved but returned no closes since ${FROM}.`);
  process.exit(1);
}
const dates = new Set(candles.map((c) => c.date));
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const weekend = candles.filter((c) => dow(c.date) === 0 || dow(c.date) === 6);

// Every calendar day from the first close to the last. A gap is a day the
// series does not have, whatever day of the week it fell on.
const gaps: string[] = [];
const first = candles[0]!.date, last = candles.at(-1)!.date;
for (let t = Date.parse(first); t <= Date.parse(last); t += 86_400_000) {
  const d = new Date(t).toISOString().slice(0, 10);
  if (!dates.has(d)) gaps.push(d);
}

console.log(`  ${candles.length} closes, ${first} → ${last}`);
console.log(`  ${weekend.length} of them on a Saturday or Sunday`);
console.log(gaps.length
  ? `  ✗ ${gaps.length} missing day(s): ${gaps.slice(0, 8).join(", ")}`
  : `  ✓ no gaps — the series is every calendar day`);

/* --- 2. The pipeline, against a copy of the real database ------------------ */

if (!haveDatabase) {
  console.log(`\n  (no database at ${SOURCE}; skipping the second half)\n`);
  process.exit(0);
}
console.log(`\n  copied ${SOURCE} → ${COPY}\n`);

/* scope-audit: reaches the client directly because the import must happen
   AFTER the line above repointed KHIPU_DB at a throwaway copy. `@/db` opens its
   connection at module load, so a static import — including an indirect one via
   `globalScope` — would open the REAL financial database before this script got
   a chance to say otherwise. The dynamic import is the whole safety mechanism,
   not a style choice. */
/* THE SQLITE CLIENT, WHICH SINCE khipu-private#149 IS INSIDE THE ADAPTER. `@/db` no longer
   exports a query builder at all; this script needs the real handle to prove
   which FILE it opened, so it names the adapter that owns it. */
const { db } = await import("@/storage/sqlite/client");
assertPointedAtTheCopy(db.$client.name);

/* THE DOMAIN CALLS GO THROUGH OPERATIONS, as SYSTEM, and ALL OF THEM ARE DYNAMIC
   IMPORTS FOR THE SAME REASON `./_scope` IS: each reaches `@/db`, which opened its
   connection the moment it was first evaluated. The two raw SELECTs below stay —
   they read the copy's holdings and securities in the exact shape this check
   prints, and nothing in a Service returns that — as does the filename assertion,
   which is why this file is on `DIAGNOSTICS` in `scripts/storage-tools.ts`. */
const { scriptScope, systemCtx } = await import("./_scope");
const { syncPricesNow } = await import("@/services/prices");
const { getPerformance } = await import("@/services/portfolio");
const { securityKeyFor } = await import("@/lib/prices/sync");
type SecurityIdentity = import("@/lib/prices/sync").SecurityIdentity;

// The original argv, so `--user` still selects on a multi-user database.
const { scope } = await scriptScope(process.argv.slice(2));
const ctx = systemCtx(scope);
const r = await syncPricesNow(ctx);
console.log(
  `  sync: ${r.resolved} newly resolved · ${r.pricesWritten} closes · `
  + `${r.holdingsValued} positions revalued`,
);
for (const u of r.unresolved) console.log(`    ! ${u.name}: ${u.reason}`);
for (const w of r.warnings) console.log(`    ! ${w}`);

/* THE KEY COMES FROM `securityKeyFor`, not from a `'coin:' || …` expression
   written again here. A fifth copy of that rule is a fifth thing to forget when
   it changes — and it silently yields nothing where `symbol_hint` is null. */
type CoinHolding = SecurityIdentity & {
  shares: number; cost: number | null; mv: number | null;
  asOf: string | null; src: string | null;
};
type CoinPricing = {
  symbol: string | null; currency: string | null; provider: string | null;
  err: string | null; priceFrom: string | null; priceDays: number;
};

const holdings = db.$client.prepare(
  `SELECT h.name, h.isin, h.asset_class AS assetClass, h.symbol_hint AS symbolHint,
          h.shares, h.cost_basis AS cost, h.market_value AS mv,
          h.market_value_as_of AS asOf, h.market_value_source AS src
     FROM holdings h WHERE h.user_id = ? AND h.asset_class = 'crypto'`,
).all(scope.userId) as CoinHolding[];

const securityFor = db.$client.prepare(
  `SELECT sec.symbol, sec.currency, sec.provider, sec.resolve_error AS err,
          (SELECT MIN(date) FROM prices WHERE symbol = sec.symbol) AS priceFrom,
          (SELECT COUNT(*) FROM prices WHERE symbol = sec.symbol) AS priceDays
     FROM securities sec WHERE sec.id = ?`,
);

const coins = holdings.map((h) => ({
  ...h, ...(securityFor.get(securityKeyFor(h)) as CoinPricing | undefined),
}));

if (!coins.length) console.log("\n  no crypto holdings in this database.\n");

for (const c of coins) {
  const gain = c.mv != null && c.cost != null ? Number(c.mv) - Number(c.cost) : null;
  console.log(
    `\n  ${c.name}  ${c.shares} units`
    + `\n    pair        ${c.symbol ?? "—"} (${c.currency ?? "—"}) at ${c.provider ?? "—"}`
    + `\n    closes      ${c.priceDays ?? 0}, from ${c.priceFrom ?? "—"}`
    + `\n    cost        ${Number(c.cost).toFixed(2)}`
    + `\n    market      ${c.mv != null ? Number(c.mv).toFixed(2) : "— (unpriced)"}`
    + ` ${c.src ? `[${c.src}, ${c.asOf}]` : ""}`
    + `\n    gain        ${gain != null ? gain.toFixed(2) : "—"}`
    + (c.err ? `\n    !           ${c.err}` : ""),
  );
}

/* THE CURVE, AND WHERE IT STARTS. A coin whose pair listed after the portfolio
   did contributes nothing before that date, and the value series has to say so
   rather than carrying a zero that reads as a holding worth nothing. */
const perf = (await getPerformance(ctx)).performance;
if (perf) {
  const withCoin = perf.points.filter((p) => p.unpriced);
  console.log(
    `\n  curve: ${perf.points.length} days, ${perf.points[0]!.date} → ${perf.points.at(-1)!.date}`
    + `\n    volatility ${perf.volatility.toFixed(1)}%  ·  TWR ${perf.twr.toFixed(1)}%`
    + `\n    ${withCoin.length} day(s) carry an unpriced position`,
  );
  for (const w of perf.warnings) console.log(`    ! ${w.slice(0, 160)}`);
}
console.log();
