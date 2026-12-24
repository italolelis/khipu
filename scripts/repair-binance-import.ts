/**
 * Repair what a Binance import stored before a fill was a trade.
 *
 *   - Binance fill rows (the coin leg, the stablecoin leg, a card purchase) get
 *     `movement = 'trade'`, so income and spending queries fold them.
 *   - `coin:*` securities minted from trade history alone are named after their coin,
 *     filed as crypto, and, if a non-crypto provider resolved them, stripped of that
 *     symbol and provider so the next price sync resolves them at the exchange. The value
 *     that symbol priced is cleared with it, so net worth reads cost until a sync prices the coin.
 *   - A fiat-for-stablecoin fill the old mapper stored as two rows in the reporting-currency
 *     account (`coin:BRL` plus `<id>-stable`) is re-homed to the single row a sync books now:
 *     the fiat's own account, the same external id. Without that a full re-sync inserts the new
 *     row beside the old pair and the stablecoin is counted twice.
 *
 * Every write of an `--apply`, the shared securities included, commits or rolls back together
 * with the operation's audit row.
 *
 * A COIN SECURITY IS SHARED BY EVERY USER OF THE DATABASE. Renaming one or clearing its listing,
 * run for one user, changes it for all. Another user's rows, holdings and typed listings are not
 * touched, but a listing they typed does not hold the shared one back, and once a price sync
 * resolves the coin at the exchange their ticker is asked there. A listing YOU typed does hold it.
 *
 * AN OLD ROW CARRYING YOUR OWN WORK (a hand-filed category, splits, a note, a hand-set internal
 * flag, a subscription link or lock, a work expense, a property cost or instalment, a loan event, an
 * equity payout) is never deleted. If the trade is counted on another row, it stays with its date,
 * amount and that work, marked internal and holding no coin; its date and row id are printed.
 *
 * Derived data is not rebuilt here, and `src/lib/binance-repair.ts` says why. Run the
 * price sync afterwards (the app's Sync button) so the cleared coins are resolved and
 * valued; that needs the network and is not done here.
 *
 * DRY RUN BY DEFAULT: counts only, never amounts, and no row is changed. Opening the database can
 * still create the SQLite file, enable WAL or rebuild a view; that is initialisation, not the
 * repair. `--apply` writes. A second `--apply` changes nothing if nothing else changed the data in
 * between. If a sync, an import, an edit or another user's repair did, it can write again,
 * including clearing a market value.
 *
 * ORDER: run this BEFORE the full Binance re-sync. After it, the re-sync upserts the repaired
 * rows in place. Run after, it collapses the old pair and the new row instead. Both ways the trade
 * ends up counted once.
 *
 *   npx tsx scripts/repair-binance-import.ts                     # show me
 *   npx tsx scripts/repair-binance-import.ts --apply             # do it
 *   npx tsx scripts/repair-binance-import.ts --user <id|email>   # with several users
 *
 * Rehearse on a copy first, always (a SQLite database; `VACUUM INTO`, not `cp`):
 *
 *   sqlite3 data/khipu.db "VACUUM INTO '.tmp/rehearse.db'"
 *   DATABASE_ADAPTER=sqlite KHIPU_DB=.tmp/rehearse.db npx tsx scripts/repair-binance-import.ts --apply
 *
 * Name the adapter: with `.env.local` configured for Postgres, `KHIPU_DB` alone is ignored and the
 * "rehearsal" writes to the real database. Stated, a configured Postgres makes the run refuse.
 *
 * On Postgres, restore a `pg_dump` into a FRESH database and point the environment at
 * it (`docs/self-hosting/backups.md` § Snapshot and restore).
 *
 * THERE IS NO UNDO. Take a snapshot before `--apply` (the same two commands) and restore it to go
 * back. Stop the app while it runs: it writes back the facts it read. If a sync did overlap, run
 * the repair again.
 */
import { config as dotenv } from "dotenv";

/* .env.local, not .env, and BEFORE the storage modules load. Plain `dotenv/config`
   reads .env, finds nothing, and the script then opens an empty SQLite file in
   data/ instead of the configured Postgres: found in testing. */
dotenv({ path: ".env.local", quiet: true });
const { scriptScope, systemCtx } = await import("./_scope");
const { repairBinanceImport } = await import("@/services/prices");

const { scope, rest } = await scriptScope();
const apply = rest.includes("--apply");

const n = await repairBinanceImport(systemCtx(scope), { apply });

console.log(`\n${apply ? "Applied" : "Dry run — no row changed; --apply would change"}:`);
console.log(`  ${n.fills} Binance fill rows marked as trades`);
console.log(`  ${n.fillsRehomed} fiat-for-stablecoin fills (an old two-row pair each) re-homed to the row a sync books`);
console.log(`  ${n.securitiesNamed} coin securities named after their coin and filed as crypto`);
console.log(`  ${n.securitiesRerouted} coin securities cleared of a non-crypto provider's symbol`);
console.log(`  ${n.holdingsUnvalued} holdings unvalued: a market value that symbol priced, so they read at cost until a price sync`);
if (n.securitiesNamed + n.securitiesRerouted) {
  console.log("\nCoin securities are shared: every user of this database sees those two changes.");
}
if (n.retired.length) {
  console.log(`\nOld rows carrying your own filing, splits, notes or links: ${n.retired.length}. Each is kept with it, marked`);
  console.log("internal and holding no coin; the trade is counted once, on another row of the same date.");
  for (const r of n.retired) console.log(`  ${r.date}  row ${r.id}`);
  console.log("Nothing is needed from you. They are under Transactions, filter internal.");
}
if (n.sameDaySales.length) {
  console.log(`\nA sale of the same stablecoin later that day may now read as unmatched: ${n.sameDaySales.join(", ")}.`);
}
if (n.securitiesHandSet) {
  console.log(`\nLeft as they are: ${n.securitiesHandSet} coin securities on another provider whose listing you typed.`);
}
if (n.fiatAsCoin) {
  console.log(`\nNot re-homed: ${n.fiatAsCoin} rows book a fiat currency as a coin (for example BRL) with no stablecoin leg to pair them with.`);
  console.log("They are marked as trades with the other fills and otherwise left. Check them after a re-sync.");
}
if (!apply) console.log("\nRe-run with --apply to write.\n");
else console.log("\nRun a price sync so the cleared coins resolve at the exchange.\n");
