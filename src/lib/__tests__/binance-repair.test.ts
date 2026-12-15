import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mergedPeriods } from "@/db/rollup";
import { providerIdFor } from "@/lib/prices/routing";
import { applyRules, ruleGuard, SEED_RULES } from "@/lib/rules";
import { readerSecurities, securityCoverage, syncSecurities } from "@/lib/prices/sync";
import { globalScope, scopeFor } from "@/lib/scope";
import { repairBinanceImport } from "@/services/prices";
import { systemContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE REPAIR OF ROWS A BINANCE IMPORT STORED BEFORE A FILL WAS A TRADE.

   Dry run by default is the whole safety of the script, so the first thing pinned is
   that counting changes no row. Then that an apply does exactly what was counted,
   touches no category, and that a second apply with nothing changed in between finds nothing.

   A fresh user and fresh coin keys, because `securities` is shared by every file.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const shared = globalScope().shared;
const scope = scopeFor(randomUUID());
const ctx = systemContext(scope);
const COIN = `RA${tag}`;
const ID = `coin:${COIN}`;

await scope.store.users.ensure({ email: `binrepair-${tag}@example.invalid` });
const binance = await scope.store.accounts.create({
  name: "Binance EUR", kind: "brokerage", currency: "EUR", institution: "binance", sourceKey: `binrepair-${tag}`,
});
const other = await scope.store.accounts.create({
  name: "Broker", kind: "brokerage", currency: "EUR", institution: "degiro", sourceKey: `binrepair-other-${tag}`,
});
const row = (accountId: string, externalId: string, over: Record<string, unknown> = {}) => scope.store.transactions.create({
  accountId, externalId, date: "2024-03-01", amount: -10, currency: "EUR", description: `BUY ${COIN} via EUR`,
  counterparty: "Binance", securityId: ID, quantity: 1, pricePerShare: 10, ...over,
});
await row(binance.id, "fill-1");
await row(binance.id, "fill-2", { amount: 10, quantity: -1, description: `SELL ${COIN} via EUR` });
await row(binance.id, "reward-1", { amount: 0, description: `REWARD ${COIN} 1 · Simple Earn`, isInternal: true, internalReason: "adapter" });
await row(binance.id, "done", { movement: "trade" });
await row(other.id, "not-binance");
await row(binance.id, "fiat-1", { securityId: "coin:BRL", description: "SELL BRL via USDT" });

await shared.securities.upsert({ id: ID, isin: null, name: "Binance", assetClass: null });
await shared.securities.resolve(ID, {
  symbol: "XYZQ.SW", currency: "USD", exchange: null, provider: "yahoo", resolvedAt: "2026-01-01",
});

const movements = async () => Object.fromEntries(
  (await scope.store.transactions.list()).map((t) => [t.externalId, t.movement]));

test("A DRY RUN COUNTS AND CHANGES NO ROW", async () => {
  const before = await movements();
  const n = await repairBinanceImport(ctx, { apply: false });

  assert.equal(n.applied, false);
  assert.equal(n.fills, 3, "the two fills and the fiat-as-coin row; not a reward, not a done row, not another broker");
  assert.equal(n.securitiesNamed, 1);
  assert.equal(n.securitiesRerouted, 1);
  assert.equal(n.fiatAsCoin, 1);
  assert.deepEqual(await movements(), before);
  const sec = await shared.securities.find(ID);
  assert.deepEqual([sec?.name, sec?.provider, sec?.symbol], ["Binance", "yahoo", "XYZQ.SW"]);
});

test("APPLY MARKS THE FILLS, FIXES THE COIN, AND SECOND APPLY FINDS NOTHING", async () => {
  const cat = (await scope.store.transactions.list()).find((t) => t.externalId === "fill-1")!;
  const n = await repairBinanceImport(ctx, { apply: true });
  assert.equal(n.applied, true);

  const after = await movements();
  assert.equal(after["fill-1"], "trade");
  assert.equal(after["fill-2"], "trade");
  assert.equal(after["reward-1"], null, "a reward is neither a fill nor a trade");
  assert.equal(after["not-binance"], null, "another broker's row is not this repair's");

  const fill = (await scope.store.transactions.list()).find((t) => t.externalId === "fill-1")!;
  assert.deepEqual(
    [fill.amount, fill.date, fill.securityId, fill.quantity, fill.categoryId, fill.isInternal],
    [cat.amount, cat.date, cat.securityId, cat.quantity, cat.categoryId, cat.isInternal],
    "only the movement may change",
  );

  const sec = await shared.securities.find(ID);
  assert.equal((await readerSecurities(scope)).find((s) => s.id === ID)?.name, COIN, "the reader's own name, in their label");
  assert.equal(sec?.assetClass, "crypto");
  assert.equal(sec?.provider, null, "a stored provider outranks the class, so it has to go with the symbol");
  assert.equal(sec?.symbol, null);

  const again = await repairBinanceImport(ctx, { apply: true });
  assert.deepEqual(
    [again.fills, again.securitiesNamed, again.securitiesRerouted], [0, 0, 0],
    "the fiat-as-coin row is reported again, and is the only thing left",
  );
  assert.equal(again.fiatAsCoin, 1);
});

/* ---------------------------------------------------------------------------
   THE FIGURES THE REPAIR CHANGES, worked by hand on invented rows stored the old way.

   March 2025: salary 2000; a coin bought for 700 EUR; 1000 USDT swapped for another coin
   (booked as a 920 EUR buy and a 920 EUR stablecoin sale). May 2025: salary 2000; a coin sold
   for 600 EUR. Every credit is above the 500 floor under which a credit is not read as income,
   and a coin sale is not income even before the repair: the row carries a quantity.

     month  figure      before (no movement)    after (trades)
     March  income      2000                    2000
     March  spending    700 + 920 = 1620        0
     March  invested    0                       700 + 920 - 920 = 700
     May    income      2000                    2000
     May    net sales   none                    600
--------------------------------------------------------------------------- */

async function exchangeUser(label: string) {
  const own = scopeFor(randomUUID());
  await own.store.users.ensure({ email: `${label}-${randomUUID()}@example.invalid` });
  const account = await own.store.accounts.create({
    name: "Binance EUR", kind: "brokerage", currency: "EUR", institution: "binance", sourceKey: "binance-binance-EUR",
  });
  const add = (externalId: string, date: string, amount: number, over: Record<string, unknown>) =>
    own.store.transactions.create({
      accountId: account.id, externalId, date, amount, currency: "EUR", counterparty: "Binance",
      description: externalId, ...over,
    });
  return { own, account, add };
}

const figures = async (own: typeof scope, month: string) => {
  const p = (await mergedPeriods(own)).find((x) => x.id === month)!;
  const sum = (bucket: (b: string) => boolean) => p.lines.filter((l) => bucket(l.bucket)).reduce((n, l) => n + l.amount, 0);
  return { income: p.netIncome, spending: sum((b) => b !== "invest"), invested: sum((b) => b === "invest"), netSales: p.netSales ?? 0 };
};

test("THE FIGURES: A BUY LEAVES SPENDING, A SALE IS A NET SALE, A SWAP NETS TO NOTHING", async () => {
  const { own, add } = await exchangeUser("figures");
  const bank = await own.store.accounts.create({ name: "Current", kind: "checking", currency: "EUR", sourceKey: `figures-${randomUUID()}` });
  for (const month of ["2025-03", "2025-05"]) {
    await own.store.transactions.create({
      accountId: bank.id, externalId: `pay-${month}`, date: `${month}-25`, amount: 2000, currency: "EUR",
      description: "Salary", counterparty: "Example Employer",
    });
  }
  const coin = (c: string, quantity: number) => ({ securityId: `coin:${c}${tag}`, quantity, pricePerShare: 1 });
  await add("buy", "2025-03-03", -700, coin("FA", 1));
  await add("swap", "2025-03-10", -920, coin("FB", 0.1));
  await add("swap-stable", "2025-03-10", 920, coin("USDT", -1000));
  await add("sell", "2025-05-12", 600, coin("FA", -0.5));

  assert.deepEqual(await figures(own, "2025-03"), { income: 2000, spending: 1620, invested: 0, netSales: 0 });
  assert.deepEqual(await figures(own, "2025-05"), { income: 2000, spending: 0, invested: 0, netSales: 0 });

  await repairBinanceImport(systemContext(own), { apply: true });

  assert.deepEqual(await figures(own, "2025-03"), { income: 2000, spending: 0, invested: 700, netSales: 0 });
  assert.deepEqual(await figures(own, "2025-05"), { income: 2000, spending: 0, invested: 0, netSales: 600 });
});

test("ROWS THE STARTER RULE ALREADY MARKED INTERNAL WERE IN NO FIGURE, AND STILL ARE NOT", async () => {
  /* The starter rule `^(buy|sell|…)` marks a row internal from its description, which a fill's begins
     with. A reader who installed it never saw the wrong income or spending. */
  const starter = SEED_RULES[0]!;
  const hit = applyRules([{
    id: 1, pattern: starter.pattern, matchField: "description", categoryId: null, accountId: null,
    marksInternal: true, priority: 1,
  } as unknown as Parameters<typeof applyRules>[0][number]],
  { description: "SELL FA via EUR", counterparty: "Binance", accountId: "x", securityId: "coin:FA" }, ruleGuard([]));
  assert.equal(hit?.marksInternal, true, "a fill's own description matches it");

  const { own, add } = await exchangeUser("starter");
  const bank = await own.store.accounts.create({ name: "Current", kind: "checking", currency: "EUR", sourceKey: `starter-${randomUUID()}` });
  await own.store.transactions.create({
    accountId: bank.id, externalId: "pay", date: "2025-03-25", amount: 2000, currency: "EUR",
    description: "Salary", counterparty: "Example Employer",
  });
  const ruled = { isInternal: true, internalReason: "rule", securityId: `coin:ST${tag}`, pricePerShare: 1 };
  await add("buy", "2025-03-03", -700, { ...ruled, description: "BUY ST via EUR", quantity: 1 });
  await add("sell", "2025-03-12", 600, { ...ruled, description: "SELL ST via EUR", quantity: -1 });

  const before = await figures(own, "2025-03");
  await repairBinanceImport(systemContext(own), { apply: true });
  assert.deepEqual([before, await figures(own, "2025-03")],
    Array(2).fill({ income: 2000, spending: 0, invested: 0, netSales: 0 }));
});

/** A closed coin as the old import left it, and a holding of it priced from that listing. */
async function misrouted(label: string, name = "Binance") {
  const user = await exchangeUser(label);
  const coin = `${label.toUpperCase()}${tag}`;
  const id = `coin:${coin}`;
  await user.add("fill", "2025-03-03", -10, { securityId: id, quantity: 1, pricePerShare: 10, movement: "trade" });
  await shared.securities.upsert({ id, isin: null, name, assetClass: null });
  await shared.securities.resolve(id, {
    symbol: "XYZQ.SW", currency: "USD", exchange: null, provider: "yahoo", resolvedAt: "2026-01-01",
  });
  const hold = (marketValueSource: "provider" | "manual" = "provider") => user.own.store.holdings.replace([user.account.id], [
    { accountId: user.account.id, name: coin, value: 10, shares: 1, assetClass: "crypto", symbolHint: coin,
      marketValue: 999, marketValueAsOf: "2026-01-01", marketValueSource },
  ]);
  await hold();
  const value = async () => (await user.own.store.holdings.list())[0]!.marketValue;
  return { ...user, coin, id, hold, value };
}

test("A LISTING THE READER TYPED IS LEFT, WITH THE VALUE IT PRICED, AND IS NOT FLAGGED", async () => {
  const { own, id, value } = await misrouted("typed");
  const before = await securityCoverage(own);
  await own.store.securityOverrides.set(id, "TYPEDQ-EUR", "2026-01-02", "yahoo");
  assert.equal((await securityCoverage(own)).misrouted, before.misrouted - 1);

  const n = await repairBinanceImport(systemContext(own), { apply: true });

  assert.deepEqual([n.securitiesHandSet, n.securitiesRerouted, n.holdingsUnvalued], [1, 0, 0]);
  assert.equal((await shared.securities.find(id))?.provider, "yahoo", "their ticker is priced where it was checked");
  assert.equal(await value(), 999);
});

test("A WRONG VALUE THAT SURVIVES OR COMES BACK AFTER THE UNRESOLVE IS CLEARED BY THE NEXT RUN", async () => {
  /* A price sync that read the old symbol before the repair committed writes its value after it, and a
     second user of a shared coin finds the symbol already cleared by the first user's run. Both leave a
     provider value on a coin with no listing. */
  const { own, value, hold } = await misrouted("late");
  await repairBinanceImport(systemContext(own), { apply: true });
  assert.equal(await value(), null);
  await hold();

  const n = await repairBinanceImport(systemContext(own), { apply: true });
  assert.deepEqual([n.securitiesRerouted, n.holdingsUnvalued], [0, 1]);
  assert.equal(await value(), null);
  assert.equal((await repairBinanceImport(systemContext(own), { apply: true })).holdingsUnvalued, 0);
});

test("A VALUE THE READER TYPED SURVIVES, ON THE FIRST RUN AND ON A LATER ONE", async () => {
  const { own, value, hold } = await misrouted("byhand");
  await hold("manual");
  const first = await repairBinanceImport(systemContext(own), { apply: true });
  const second = await repairBinanceImport(systemContext(own), { apply: true });
  assert.deepEqual([first.holdingsUnvalued, second.holdingsUnvalued, await value()], [0, 0, 999]);
});

test("THE NAME THE REPAIR WRITES IS THE ONE THE PRICE SYNC WRITES, SO NEITHER UNDOES THE OTHER", async () => {
  const { own, account, coin, id } = await misrouted("twice");
  await own.store.holdings.replace([account.id], [coin, `${coin} second`].map((name) => (
    { accountId: account.id, name, value: 1, shares: 1, assetClass: "crypto", symbolHint: coin })));
  await repairBinanceImport(systemContext(own), { apply: true });
  await syncSecurities(own);
  assert.equal((await repairBinanceImport(systemContext(own), { apply: false })).securitiesNamed, 0, id);
});

test("ONE USER'S RUN CHANGES THE SHARED COIN FOR EVERYONE, AND NOTHING THAT IS ANOTHER USER'S OWN", async () => {
  /* `securities` has no user. A second user holds the same coin, priced from a ticker they typed. */
  const mine = await misrouted("shared");
  const theirs = await exchangeUser("shared-other");
  await theirs.add("theirs", "2025-03-03", -10, { securityId: mine.id, quantity: 1, pricePerShare: 10 });
  await theirs.own.store.holdings.replace([theirs.account.id], [{
    accountId: theirs.account.id, name: mine.coin, value: 10, shares: 1, assetClass: "crypto", symbolHint: mine.coin,
    marketValue: 777, marketValueAsOf: "2026-01-01", marketValueSource: "provider",
  }]);
  await theirs.own.store.securityOverrides.set(mine.id, "TYPEDQ-EUR", "2026-01-02", "yahoo");
  const stored = async () => ({
    transactions: await theirs.own.store.transactions.list(), holdings: await theirs.own.store.holdings.list(),
    typed: await theirs.own.store.securityOverrides.list(),
  });
  const before = await stored();

  await repairBinanceImport(systemContext(mine.own), { apply: true });

  assert.deepEqual(await stored(), before, "their rows, holdings and typed listing are theirs");
  const sec = (await shared.securities.find(mine.id))!;
  assert.deepEqual([sec.provider, sec.symbol], [null, null], "their typed listing does not hold the shared one");
  assert.equal(providerIdFor(sec), "binance", "so once a sync resolves the coin, their ticker is asked of the exchange");

  const own = await repairBinanceImport(systemContext(theirs.own), { apply: true });
  assert.equal(own.holdingsUnvalued, 0, "their own run leaves the value their ticker priced");
  assert.equal((await theirs.own.store.holdings.list())[0]!.marketValue, 777);
});

/* ---------------------------------------------------------------------------
   THE SCRIPT ITSELF, on a user this file made, in the test database.
--------------------------------------------------------------------------- */

test("THE SCRIPT ONLY COUNTS BY DEFAULT, WRITES ON --apply, AND THEN FINDS NOTHING", async () => {
  const { own, id, value } = await misrouted("script");
  /* Every row the repair can write, so "writes nothing" means the rows and not only the counts. */
  const stored = async () => ({
    transactions: await own.store.transactions.list(), accounts: await own.store.accounts.list(),
    holdings: await own.store.holdings.list(), security: await shared.securities.find(id),
  });
  await own.store.transactions.create({
    accountId: (await own.store.accounts.list())[0]!.id, externalId: "old", date: "2025-03-04", amount: -5,
    currency: "EUR", description: "old fill", counterparty: "Binance", securityId: id, quantity: 1, pricePerShare: 5,
  });
  const run = (...args: string[]) => {
    /* THE ADAPTER IS STATED, because the script reads `.env.local`, which must not point a test
       at a real database: dotenv leaves a variable that is already set. */
    const r = spawnSync("npx", ["--no-install", "tsx", "scripts/repair-binance-import.ts", "--user", own.userId, ...args], {
      encoding: "utf8", env: { ...process.env, DATABASE_ADAPTER: process.env.DATABASE_ADAPTER ?? "sqlite" },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };

  const before = await stored();
  assert.match(run(), /Dry run[\s\S]*\b1 Binance fill rows[\s\S]*\b1 holdings unvalued/);
  assert.deepEqual(await stored(), before, "the default writes nothing");
  assert.match(run("--apply"), /Applied:[\s\S]*\b1 Binance fill rows/);
  assert.equal(await value(), null);
  const after = await stored();
  assert.match(run("--apply"), /\b0 Binance fill rows[\s\S]*\b0 coin securities named[\s\S]*\b0 coin securities cleared[\s\S]*\b0 holdings unvalued/);
  assert.deepEqual(await stored(), after, "a second apply changes no row");
});
