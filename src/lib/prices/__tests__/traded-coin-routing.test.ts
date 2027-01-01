import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { binanceProvider } from "../binance";
import { resolveSymbols, syncSecurities } from "../sync";
import { yahooProvider } from "../yahoo";

/* ---------------------------------------------------------------------------
   A COIN KNOWN ONLY FROM ITS TRADES IS STILL A COIN.

   A coin traded and no longer held has no holding row, so its security is built
   from the trade history alone, which carries a counterparty and no class. It
   was filed under the counterparty's name ("Binance") with no class, so it went
   to the securities provider, whose name search can answer with an unrelated
   listing and price the coin as that.

   `routing.ts` still never reads a class out of an identifier. What changes is
   the one place that mints `coin:` securities from trades.

   Fresh random keys and users, because `securities` is shared by every file.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const shared = globalScope().shared;

const real = { yahoo: yahooProvider.resolve, binance: binanceProvider.resolve };
after(() => {
  yahooProvider.resolve = real.yahoo;
  binanceProvider.resolve = real.binance;
});

async function tradedOnly(securityId: string, counterparty: string) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tradedcoin-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Account", kind: "brokerage", currency: "EUR", sourceKey: `tradedcoin-${scope.userId}`,
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2024-01-02", amount: 10, currency: "EUR",
    description: "SELL", counterparty, externalId: `tc-${scope.userId}`,
    securityId, quantity: -1, pricePerShare: 10,
  });
  return scope;
}

test("A COIN KNOWN ONLY FROM ITS TRADES IS NEVER PRICED BY THE SECURITIES PROVIDER", async () => {
  const coin = `TA${tag}`;
  const scope = await tradedOnly(`coin:${coin}`, "Binance");
  /* The securities provider answers any name with a listing: the wrong-asset success. */
  yahooProvider.resolve = async () => ({ symbol: `OTHER${tag}.SW`, currency: "USD", exchange: "SIX" });
  binanceProvider.resolve = async () => ({ symbol: `${coin}EUR`, currency: "EUR", exchange: "Binance" });

  await syncSecurities(scope);
  await resolveSymbols(scope);

  const sec = await shared.securities.find(`coin:${coin}`);
  assert.equal(sec?.symbol, `${coin}EUR`);
  assert.equal(sec?.provider, "binance");
  assert.equal(sec?.assetClass, "crypto");
  assert.equal(sec?.name, coin, "the counterparty is the exchange, not the coin");
});

test("A SECURITY KEYED BY AN ISIN STILL TAKES THE COUNTERPARTY FOR ITS NAME", async () => {
  const isin = `XS${tag}00`;
  const scope = await tradedOnly(isin, `Test Fund ${tag}`);

  await syncSecurities(scope);

  const sec = await shared.securities.find(isin);
  assert.equal(sec?.name, `Test Fund ${tag}`);
  assert.equal(sec?.assetClass ?? null, null);
});
