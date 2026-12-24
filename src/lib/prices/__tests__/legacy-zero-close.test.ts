import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import { isPriced } from "@/lib/portfolio";
import { valueHoldings } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   A CLOSE OF ZERO OR LESS WRITES NOTHING, AND NOTHING STORED IS EVER CLEARED.

   The old sync wrote `marketValue: 0` stamped "provider" from a stored close of
   zero (and a negative value from a negative close), and rounded a value under half a
   cent to 0. The read treats a provider value of zero or less as no price, so those
   rows are held at cost. The sync's part is to stop adding to them: it skips a
   non-positive close, so a valuation made from a real close survives a delisting, a
   feed glitch or a revised candle, and it keeps a sub-cent value.

   The sync does NOT clear a stored value. A refetch upserts the close for its own day,
   so the close a stored value came from cannot be told apart from its revision, and a
   clear would erase a real valuation that nothing could bring back. The store port
   keeps `clearProviderValue` for a deliberate repair; the last test pins its guards.

   The security, symbol and close are shared rows keyed on codes no other suite
   uses. THE FIXTURES ARE INVENTED.
--------------------------------------------------------------------------- */

const USER = randomUUID();
const scope = scopeFor(USER);
const shared = globalScope().shared;
const DATE = "2024-06-01";
const LATER = "2024-06-10";

await scope.store.users.ensure({ name: "Legacy zero", email: "legacyzero@example.invalid" });
const account = await scope.store.accounts.create({
  sourceKey: "legacyzero-broker", name: "Broker", kind: "brokerage", currency: "EUR",
});

const symbolOf = (name: string) => `LZ${name.replace(/\W/g, "").toUpperCase()}`;
async function fixture(name: string, close: number) {
  const id = `name:${name.toLowerCase()}`;
  await shared.securities.upsert({ id, isin: null, name, assetClass: null });
  await shared.securities.resolve(id, {
    symbol: symbolOf(name), currency: "EUR", exchange: null, provider: "test", resolvedAt: DATE,
  });
  await shared.prices.record(symbolOf(name), [{ date: DATE, close }], "EUR");
}

/* The state the old sync left: a stored zero close, valued to a provider zero. */
const ZEROED = "Legacy zeroed fund";
/* A written-off holding the reader set by hand. */
const WRITTEN_OFF = "Legacy written-off fund";
const HEALTHY = "Legacy healthy fund";
/* 10 units at this close are worth 0.001, under half a cent. */
const DUST = "Legacy dust fund";
/* A real valuation, then a newer close of zero: a feed that delisted or glitched. */
const GLITCHED = "Legacy glitched fund";
/* A real valuation, whose own day's close is revised to zero or below afterwards. The Prices port
   upserts a close per symbol and day, and a sync re-fetches the last five days, so this happens. */
const REVISED_TO_ZERO = "Legacy revised-to-zero fund";
const REVISED_TO_LESS = "Legacy revised-below-zero fund";
/* A value under half a cent the OLD sync rounded to a stored 0, with a real close since. */
const ROUNDED = "Legacy rounded fund";
/* The old sync's value from a negative close: 10 units at -1. */
const NEGATIVE = "Legacy negative fund";

await fixture(ZEROED, 0);
await fixture(WRITTEN_OFF, 0);
await fixture(HEALTHY, 50);
await fixture(DUST, 0.0001);
await fixture(GLITCHED, 20);
await shared.prices.record(symbolOf(GLITCHED), [{ date: LATER, close: 0 }], "EUR");
await fixture(REVISED_TO_ZERO, 0.0001);
await fixture(REVISED_TO_LESS, 0.0001);
await fixture(ROUNDED, 0.0001);
await fixture(NEGATIVE, -1);

/* No symbol, so the sync never reaches it: the port's clear is exercised on it alone. */
const CLEARABLE = "Legacy clearable fund";

const NAMES = [ZEROED, WRITTEN_OFF, HEALTHY, DUST, GLITCHED, REVISED_TO_ZERO, REVISED_TO_LESS, ROUNDED, NEGATIVE, CLEARABLE];
await scope.store.holdings.replace([account.id], NAMES.map((name) => ({
  accountId: account.id, name, value: 1000, costBasis: 1000, shares: 10,
})));
const rows = async () => scope.store.holdings.list();
const byName = async (name: string) => (await rows()).find((h) => h.name === name)!;
/* What `isPriced` is given in the app: an absent value is `undefined`, not the port's `null`. */
const priced = (h: Awaited<ReturnType<typeof byName>>) =>
  isPriced({ marketValue: h.marketValue ?? undefined, marketValueSource: h.marketValueSource ?? undefined });
const stored = (h: Awaited<ReturnType<typeof byName>>) => [h.marketValue, h.marketValueAsOf, h.marketValueSource];
const provider = async (name: string, marketValue: number) =>
  scope.store.holdings.value((await byName(name)).id, { marketValue, marketValueAsOf: DATE, marketValueSource: "provider" });

await provider(ZEROED, 0);
await provider(GLITCHED, 200);
await provider(ROUNDED, 0);
await provider(NEGATIVE, -10);
/* 10 units at 0.0001 are worth 0.001. */
await provider(REVISED_TO_ZERO, 0.001);
await provider(REVISED_TO_LESS, 0.001);
await scope.store.holdings.setManualValue((await byName(WRITTEN_OFF)).id, {
  marketValue: 0, marketValueAsOf: DATE, marketValueSource: "manual",
});
/* THE SAME-DAY REVISION. The feed corrects the close it gave for DATE to zero, or below. */
await shared.prices.record(symbolOf(REVISED_TO_ZERO), [{ date: DATE, close: 0 }], "EUR");
await shared.prices.record(symbolOf(REVISED_TO_LESS), [{ date: DATE, close: -1 }], "EUR");

/* Read before any test runs a sync. */
const roundedBefore = priced(await byName(ROUNDED));

test("A LEGACY PROVIDER ZERO READS AS NO PRICE, BEFORE AND AFTER THE SYNC", async () => {
  assert.equal(priced(await byName(ZEROED)), false);
  await valueHoldings(scope);
  const h = await byName(ZEROED);
  assert.deepEqual(stored(h), [0, DATE, "provider"], "the sync cleared or rewrote a stored value");
  assert.equal(priced(h), false, "held at cost, not at nothing");
});

test("A LEGACY NEGATIVE PROVIDER VALUE STAYS OUT OF THE FIGURES", async () => {
  assert.equal(priced(await byName(NEGATIVE)), false);
  await valueHoldings(scope);
  const h = await byName(NEGATIVE);
  assert.deepEqual(stored(h), [-10, DATE, "provider"]);
  assert.equal(priced(h), false, "a negative value became a market value");
});

test("A VALID EARLIER PROVIDER VALUATION SURVIVES A NEWER ZERO CLOSE", async () => {
  await valueHoldings(scope);
  const h = await byName(GLITCHED);
  assert.deepEqual(stored(h), [200, DATE, "provider"], "a real valuation was overwritten or restamped by a close it was not made from");
  assert.equal(priced(h), true);
});

test("A SAME-DAY REVISION OF THE CLOSE TO ZERO LEAVES THE STORED VALUATION INTACT", async () => {
  await valueHoldings(scope);
  const h = await byName(REVISED_TO_ZERO);
  assert.deepEqual(stored(h), [0.001, DATE, "provider"]);
  assert.equal(priced(h), true, "a real price was cleared back to cost");
});

test("A SAME-DAY REVISION OF THE CLOSE BELOW ZERO LEAVES THE STORED VALUATION INTACT", async () => {
  await valueHoldings(scope);
  const h = await byName(REVISED_TO_LESS);
  assert.deepEqual(stored(h), [0.001, DATE, "provider"]);
  assert.equal(priced(h), true);
});

test("A ZERO THE READER WROTE OFF BY HAND IS NOT TOUCHED", async () => {
  await valueHoldings(scope);
  const h = await byName(WRITTEN_OFF);
  assert.deepEqual([h.marketValue, h.marketValueSource], [0, "manual"]);
});

test("A POSITIVE CLOSE STILL VALUES A HOLDING", async () => {
  await valueHoldings(scope);
  assert.equal((await byName(HEALTHY)).marketValue, 500);
});

test("A REAL CLOSE ON A DUST BALANCE IS NOT ROUNDED DOWN TO ZERO", async () => {
  await valueHoldings(scope);
  const h = await byName(DUST);
  assert.equal(h.marketValueSource, "provider");
  assert.ok(Math.abs(h.marketValue! - 0.001) < 1e-9, `stored ${h.marketValue}`);
  assert.equal(priced(h), true);
});

test("A LEGACY ZERO ROUNDED FROM A REAL CLOSE IS REPLACED BY THE NEXT REAL CLOSE, NOT CLEARED", async () => {
  assert.equal(roundedBefore, false, "held at cost until the next sync");
  await valueHoldings(scope);
  const h = await byName(ROUNDED);
  assert.ok(Math.abs(h.marketValue! - 0.001) < 1e-9, `stored ${h.marketValue}`);
  assert.equal(priced(h), true);
});

test("THE PORT'S CLEAR TAKES ONLY A PROVIDER VALUE, ONLY ITS OWN HOLDER'S, AND NEVER A MANUAL ONE", async () => {
  const { id } = await byName(CLEARABLE);
  await provider(CLEARABLE, 0.001);
  /* Another reader's scope cannot clear it. */
  await scopeFor(randomUUID()).store.holdings.clearProviderValue(id);
  assert.deepEqual(stored(await byName(CLEARABLE)), [0.001, DATE, "provider"]);
  /* A figure the reader typed since survives it. */
  await scope.store.holdings.setManualValue(id, { marketValue: 17, marketValueAsOf: LATER, marketValueSource: "manual" });
  await scope.store.holdings.clearProviderValue(id);
  assert.deepEqual(stored(await byName(CLEARABLE)), [17, LATER, "manual"]);
  /* A provider value is cleared, all three columns. */
  await provider(CLEARABLE, 0.001);
  await scope.store.holdings.clearProviderValue(id);
  assert.deepEqual(stored(await byName(CLEARABLE)).map((v) => v ?? null), [null, null, null]);
});

after(async () => {
  for (const a of await scope.store.accounts.list()) await scope.store.accounts.remove(a.id);
});
