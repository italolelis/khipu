import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import { globalScope, scopeFor, type Scope } from "@/lib/scope";
import { analysePerformance, performanceKey } from "@/lib/performance";
import { getLivePrices, liveFeed } from "@/services/prices";
import { sessionContext } from "@/services/operation";
import type { InputCounter } from "@/domain/precomputed";

/* ---------------------------------------------------------------------------
   SHARED MARKET WRITES MAKE A SAVED RESULT STALE. #132, ADR-0043.

   Closes, FX rates, splits and a Security's symbol, currency or class belong to
   no reader, so they advance the one shared `market` counter, in the adapter,
   in the write's own transaction. A saved performance result names the
   counters it was built from; it is current while they all still read the
   same. Each test saves a result through `analysePerformance`, makes one
   market write, and asks the port whether the result is still current.

   Live intraday quotes are never stored, so fetching them moves nothing.
--------------------------------------------------------------------------- */

const RUN = randomUUID().slice(0, 8).toUpperCase();
const shared = () => globalScope().shared;

async function reader(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `market-${randomUUID()}@example.invalid` });
  return scope;
}

/**
 * One reader who bought one priced fund, with a performance result saved.
 * `held` also files it as a holding, which is what the live view prices.
 */
async function savedResult(
  tag: string, held = false,
): Promise<{ scope: Scope; security: string; symbol: string }> {
  const scope = await reader();
  const security = `MKT-${tag}-${RUN}`;
  const symbol = `MK${tag}.${RUN}`;
  await shared().securities.upsert({ id: security, isin: null, name: "Market counter fund", assetClass: null });
  await shared().securities.resolve(security, {
    symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-01-02",
  });
  await shared().prices.record(symbol, [
    { date: "2024-01-02", close: 100 },
    { date: "2024-03-01", close: 110 },
  ], "EUR");
  const { id: accountId } = await scope.store.accounts.create({
    sourceKey: `market-${RUN}`, name: "Broker", kind: "brokerage", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId, date: "2024-01-02", amount: -1_000, currency: "EUR",
    description: `Buy ${security}`, externalId: `${security}-buy`, securityId: security, quantity: 10,
  });
  if (held) {
    await scope.store.holdings.replace([accountId], [{
      accountId, name: "Market counter fund", isin: security, assetClass: "etf",
      value: 1_100, shares: 10, costBasis: 1_000,
    }]);
  }
  assert.ok(await analysePerformance(scope), "the fixture produced no performance");
  assert.equal(await isCurrent(scope), true, "the result just saved is not current");
  return { scope, security, symbol };
}

/** Whether the saved result's counters all still read what they were saved with. */
async function isCurrent(scope: Scope): Promise<boolean> {
  const row = await scope.store.precomputed.read("performance", performanceKey({}));
  assert.ok(row, "nothing was saved");
  const names = Object.keys(row.counters) as InputCounter[];
  assert.ok(names.includes("market"), "performance does not depend on the market counter");
  const now = await scope.store.precomputed.counters(names);
  return names.every((n) => now[n] === row.counters[n]);
}

test("A NEW CLOSING PRICE MAKES THE SAVED RESULT STALE", async () => {
  const { scope, symbol } = await savedResult("P");
  await shared().prices.record(symbol, [{ date: "2024-06-03", close: 104 }], "EUR");
  assert.equal(await isCurrent(scope), false);
});

test("A NEW FX RATE MAKES THE SAVED RESULT STALE", async () => {
  const { scope } = await savedResult("F");
  await shared().fx.record([{ quote: "USD", date: "2024-06-03", rate: 1.08 }]);
  assert.equal(await isCurrent(scope), false);
});

test("A NEW SPLIT MAKES THE SAVED RESULT STALE", async () => {
  const { scope, symbol } = await savedResult("S");
  await shared().priceSplits.record(symbol, [{ date: "2024-05-01", ratio: 2 }]);
  assert.equal(await isCurrent(scope), false);
});

test("A SECURITY RESOLVED TO A SYMBOL AND CURRENCY MAKES THE SAVED RESULT STALE", async () => {
  const { scope } = await savedResult("R");
  const other = `MKT-R2-${RUN}`;
  await shared().securities.upsert({ id: other, isin: null, name: "Another fund", assetClass: null });
  assert.equal(await isCurrent(scope), false, "filing a new Security moved nothing");
  assert.ok(await analysePerformance(scope));
  assert.equal(await isCurrent(scope), true);
  assert.equal(await shared().securities.resolve(other, {
    symbol: `MKR2.${RUN}`, currency: "USD", exchange: null, provider: "test", resolvedAt: "2024-06-03",
  }), true);
  assert.equal(await isCurrent(scope), false);
});

test("A SECURITY'S CLASS LEARNED LATER MAKES THE SAVED RESULT STALE", async () => {
  const { scope, security } = await savedResult("C");
  await shared().securities.upsert({ id: security, isin: null, name: "Market counter fund", assetClass: "etf" });
  assert.equal(await isCurrent(scope), false);
});

test("A SECURITY WRITE THAT CHANGES NOTHING LEAVES THE SAVED RESULT CURRENT", async () => {
  /* Every sync re-files every held Security. Were that a change, no result
     would ever survive a sync, and #133 would serve nothing. */
  const { scope, security, symbol } = await savedResult("N");
  await shared().securities.upsert({ id: security, isin: null, name: "Market counter fund", assetClass: null });
  assert.equal(await shared().securities.resolve(security, {
    symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-06-03",
  }), false);
  assert.equal(await isCurrent(scope), true);
});

test("A BATCH OF CLOSES ADVANCES THE MARKET COUNTER ONCE, NOT ONCE PER ROW", async () => {
  const scope = await reader();
  const before = (await scope.store.precomputed.counters(["market"])).market;
  await shared().prices.record(`MKB.${RUN}`, [
    { date: "2024-01-02", close: 1 }, { date: "2024-01-03", close: 2 }, { date: "2024-01-04", close: 3 },
  ], "EUR");
  assert.equal((await scope.store.precomputed.counters(["market"])).market, before + 1);
});

test("FETCHING LIVE QUOTES MOVES NO COUNTER", async () => {
  const { scope, symbol } = await savedResult("L", true);
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async () => "EUR");
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async () => ({
    [symbol]: { points: [{ t: "2024-06-03T10:00:00Z", close: 105 }], previousClose: 104 },
  }));
  try {
    await getLivePrices(sessionContext(scope), { range: "day" });
    assert.ok(quoteCurrency.mock.callCount() > 0, "the live view asked for nothing, so this proves nothing");
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
  assert.equal(await isCurrent(scope), true);
});

test("OVERLAPPING HISTORIES advance market once per changed series", async () => {
  const { scope, symbol } = await savedResult("OVER");
  const market = async () => (await scope.store.precomputed.counters(["market"])).market;
  let expected = await market();
  const day = { date: "2024-01-02", close: 100 };
  const last = { date: "2024-03-01", close: 110 };
  const prices = shared().prices;
  assert.equal(await prices.record(symbol, [day, last], "EUR"), 2);
  assert.equal(await market(), expected);
  for (const adjClose of [99, 98, null]) {
    await prices.record(symbol, [{ ...day, adjClose }], "EUR");
    assert.equal(await market(), ++expected);
  }
  await prices.record(symbol, [day], "USD");
  assert.equal(await market(), ++expected);
  await prices.record(symbol, [{ ...day, close: 101 }], "USD");
  assert.equal(await market(), ++expected);
  await prices.record(symbol, [last, { date: "2024-04-02", close: 111 }], "EUR");
  assert.equal(await market(), ++expected);
});

test("REPEATED FX AND SPLIT HISTORY advances market only on revision", async () => {
  const { scope, symbol } = await savedResult("REV");
  const market = async () => (await scope.store.precomputed.counters(["market"])).market;
  const date = "2024-05-01";
  const fx = (rate: number) => shared().fx.record([{ quote: "CHF", date, rate }]);
  const split = (ratio: number) => shared().priceSplits.record(symbol, [{ date, ratio }]);
  for (const record of [fx, split]) {
    await record(2);
    const before = await market();
    await record(2);
    assert.equal(await market(), before);
    await record(3);
    assert.equal(await market(), before + 1);
  }
});
