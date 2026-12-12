import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { syncPrices, syncSecurities } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   A reader's price sync fetches that reader's symbols and currencies, and no one
   else's.

   It fetched the WHOLE shared `securities` table and every currency any reader
   had declared, on every sync. Each symbol is a paced history call and a splits
   call, so one reader pressing refresh spent the shared upstream quota on every
   other reader's portfolio, and a reader who declared a junk currency added a
   failing request to everybody's sync. The cost scaled with the install rather
   than with the reader who asked (F-3613014123).

   ASSERTED ON WHAT WAS ASKED OF THE NETWORK. Every outbound URL is recorded, and
   the other reader's symbol and currency must appear in none of them. Answered
   rather than refused, so nothing a sibling file left in the shared store can
   fail this one: the assertion is about the request, not the reply.
--------------------------------------------------------------------------- */

const asked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  asked.push(decodeURIComponent(href));
  const body = new URL(href).host === "api.openfigi.com" ? [] : {};
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();

async function reader(isin: string, symbol: string, currency: string) {
  const id = randomUUID();
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `sync-scope-${id}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Depot", institution: "test", kind: "brokerage", currency,
  });
  await scope.store.holdings.replace([account.id], [{
    accountId: account.id, name: `Fund ${symbol}`, isin, value: 1000, shares: 10, costBasis: 1000,
  }]);
  await syncSecurities(scope);
  await globalScope().shared.securities.resolve(isin, {
    symbol, currency: "EUR", exchange: "XETRA", provider: "yahoo", resolvedAt: "2026-01-01",
  });
  return scope;
}

test("A READER'S SYNC ASKS FOR THEIR OWN LISTINGS AND CURRENCIES, NOT ANOTHER READER'S", async () => {
  const mineSymbol = `MINE${tag}.DE`;
  const theirSymbol = `THEIRS${tag}.DE`;
  const a = await reader(`XS${tag}11`, mineSymbol, "EUR");
  await reader(`XS${tag}12`, theirSymbol, "ISK");

  asked.length = 0;
  await syncPrices(a);

  assert.ok(asked.some((u) => u.includes(mineSymbol)), "the reader's own listing was fetched");
  assert.ok(!asked.some((u) => u.includes(theirSymbol)),
    "the reader's sync fetched another reader's listing");
  assert.ok(!asked.some((u) => /api\.frankfurter\.dev.*symbols=ISK/.test(u)),
    "the reader's sync fetched a rate for a currency only another reader declared");
});
