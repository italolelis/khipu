import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { providerIdFor } from "../routing";
import { listSecurities, securityCoverage, syncSecurities, valueHoldings } from "../sync";

/* ---------------------------------------------------------------------------
   A COIN KNOWN ONLY FROM ITS TRADES IS STILL A COIN.

   A coin traded and no longer held has no holding row, so its security is built
   from the trade history alone, and the history carries a counterparty and no class.
   The security was filed under the counterparty's name ("Binance") with no class,
   so `routing.ts` sent it to the securities provider, which resolved the NAME to an
   unrelated listing. Priced as that listing, a coin sold long ago valued at a
   stranger's close; found in testing.

   THE KEY IS THE EVIDENCE HERE, NOT THE ROUTING RULE. `routing.ts` never reads a
   class out of an identifier, and still does not. What changes is the one place
   that mints `coin:` keys from trades: it names the security after the key and files
   it as the class the key was minted from.

   Fresh random keys and user, because `securities` is shared by every file.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const shared = globalScope().shared;

async function userWithTrade(coin: string) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tradedcoin-${tag}-${coin}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Exchange", kind: "brokerage", currency: "EUR", sourceKey: `tradedcoin-${tag}-${coin}`,
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2024-01-02", amount: 10, currency: "EUR",
    description: `SELL ${coin} via EUR`, counterparty: "Binance",
    externalId: `tc-${tag}-${coin}`, securityId: `coin:${coin}`, quantity: -1, pricePerShare: 10,
  });
  return { scope, account };
}

test("A COIN KNOWN ONLY FROM ITS TRADES IS NAMED FROM ITS KEY AND ROUTED AS A COIN", async () => {
  const coin = `TA${tag}`;
  const { scope } = await userWithTrade(coin);

  await syncSecurities(scope);

  const sec = await shared.securities.find(`coin:${coin}`);
  assert.equal(sec?.name, coin, "named after the counterparty, which is the exchange and not the coin");
  assert.equal(sec?.assetClass, "crypto");
  assert.equal(providerIdFor(sec!), "binance",
    "without a class the coin goes to the securities provider, which name-matches it");
});

test("A SECURITY KEYED BY AN ISIN STILL TAKES THE COUNTERPARTY FOR ITS NAME", async () => {
  /* The change must be confined to the namespace this app mints for coins: an
     instrument with an ISIN has no other name on the trade rows. */
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tradedisin-${tag}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Broker", kind: "brokerage", currency: "EUR", sourceKey: `tradedisin-${tag}`,
  });
  const isin = `XS${tag}00`;
  await scope.store.transactions.create({
    accountId: account.id, date: "2024-01-02", amount: -10, currency: "EUR",
    description: "BUY", counterparty: `Test Fund ${tag}`, externalId: `ti-${tag}`,
    securityId: isin, quantity: 1, pricePerShare: 10,
  });

  await syncSecurities(scope);

  const sec = await shared.securities.find(isin);
  assert.equal(sec?.name, `Test Fund ${tag}`);
  assert.equal(sec?.assetClass ?? null, null);
});

test("A PRICED HOLDING WORTH LESS THAN A CENT STAYS PRICED", async () => {
  /* The market value was rounded to cents, so a coin with a real close and dust
     for a balance stored 0, which `isPriced` reads as "no quote": the hero said
     coins had no price when they had one. */
  const coin = `TB${tag}`;
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `dustvalue-${tag}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Exchange", kind: "brokerage", currency: "EUR", sourceKey: `dustvalue-${tag}`,
  });
  await scope.store.holdings.replace([account.id], [{
    accountId: account.id, name: coin, isin: null, assetClass: "crypto", symbolHint: coin,
    value: 0, shares: 0.002,
  }]);
  const id = `coin:${coin}`;
  await shared.securities.upsert({ id, isin: null, name: coin, assetClass: "crypto" });
  await shared.securities.resolve(id, {
    symbol: `${coin}EUR`, currency: "EUR", exchange: null, provider: "binance", resolvedAt: "2026-01-01",
  });
  await shared.prices.record(`${coin}EUR`, [{ date: "2026-01-01", close: 0.001 }], "EUR");

  await valueHoldings(scope);

  const h = (await scope.store.holdings.list()).find((x) => x.name === coin)!;
  assert.equal(h.marketValueSource, "provider");
  assert.ok(h.marketValue !== null && h.marketValue > 0, `stored ${h.marketValue}, which reads as unpriced`);
  assert.ok(Math.abs(h.marketValue! - 0.002 * 0.001) < 1e-9);
});

test("A COIN PRICED BY A PROVIDER THAT IS NOT THE CRYPTO ONE IS FLAGGED, NOT COUNTED AS MATCHED", async () => {
  const coin = `TC${tag}`;
  /* Coverage counts this reader's securities only (ADR-0041), so the reader trades it. */
  const { scope } = await userWithTrade(coin);
  const id = `coin:${coin}`;
  const before = await securityCoverage(scope);
  await shared.securities.upsert({ id, isin: null, name: "Binance", assetClass: null });
  await shared.securities.resolve(id, {
    symbol: "XYZQ.SW", currency: "USD", exchange: null, provider: "yahoo", resolvedAt: "2026-01-01",
  });

  const during = await securityCoverage(scope);
  assert.equal(during.total, before.total + 1);
  assert.equal(during.resolved, before.resolved, "a coin on the securities provider counted as matched");
  assert.equal(during.misrouted, before.misrouted + 1);
  const row = (await listSecurities(scope)).find((s) => s.id === id)!;
  assert.equal(row.wrongProvider, true);

  /* `resolve` writes only a row with no listing, so the wrong one is cleared first, as the repair does. */
  await shared.securities.unresolve(id);
  await shared.securities.resolve(id, {
    symbol: `${coin}EUR`, currency: "EUR", exchange: null, provider: "binance", resolvedAt: "2026-01-02",
  });
  const after = await securityCoverage(scope);
  assert.equal(after.resolved, before.resolved + 1);
  assert.equal(after.misrouted, before.misrouted);
  assert.equal((await listSecurities(scope)).find((s) => s.id === id)!.wrongProvider, false);
});

test("a misrouted coin without a symbol cannot reduce the matched count", async () => {
  const coin = `UN${tag}`;
  const { scope } = await userWithTrade(coin);
  const id = `coin:${coin}`;
  await shared.securities.upsert({ id, isin: null, name: "Test Coin", assetClass: null });
  await shared.securities.resolve(id, {
    symbol: "", currency: "USD", exchange: null, provider: "yahoo", resolvedAt: "2026-01-01",
  });
  assert.deepEqual(await securityCoverage(scope), { resolved: 0, total: 1, misrouted: 1 });
});
