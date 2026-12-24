import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { fetchPrices, syncSecurities } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   WHERE EACH SYMBOL'S HISTORY IS ASKED FROM, which `fetchPrices` now reads for
   every symbol before it fetches the first (#136).

   The reading moved; what is fetched must not. A symbol with closes is asked
   from five days before its newest, one without from the whole history, and two
   securities on one listing are one call.
--------------------------------------------------------------------------- */

const asked: URL[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  asked.push(url);
  // One close a day after whatever was asked for, so the loop writes as it goes.
  const from = Number(url.searchParams.get("period1") ?? 0);
  return new Response(JSON.stringify({ chart: { result: [{
    meta: { currency: "EUR" }, timestamp: [from + 86_400], indicators: { quote: [{ close: [10] }] },
  }] } }), { headers: { "content-type": "application/json" } });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

test("EACH SYMBOL IS ASKED FROM ITS OWN LAST CLOSE, ONCE", async () => {
  const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  const [priced, unpriced] = [`SD${tag}A.DE`, `SD${tag}B.DE`];
  const id = randomUUID();
  const scope = scopeFor(id);
  const shared = globalScope().shared;
  await scope.store.users.ensure({ email: `start-dates-${id}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Depot", institution: "test", kind: "brokerage", currency: "EUR",
  });
  // Two securities share `priced`.
  const listed = [[`XS${tag}21`, priced], [`XS${tag}22`, priced], [`XS${tag}23`, unpriced]] as const;
  await scope.store.holdings.replace([account.id], listed.map(([isin]) => ({
    accountId: account.id, name: `Fund ${isin}`, isin, value: 1000, shares: 10, costBasis: 1000,
  })));
  await syncSecurities(scope);
  for (const [isin, symbol] of listed) {
    await shared.securities.resolve(isin, {
      symbol, currency: "EUR", exchange: "XETRA", provider: "yahoo", resolvedAt: "2026-01-01",
    });
  }
  await shared.prices.record(priced, [{ date: "2025-03-10", close: 9 }], "EUR");

  await fetchPrices(scope, "2020-01-01");

  /* History and splits are separate calls on one path; history comes first. */
  const calls = (symbol: string) => asked.filter((u) => u.pathname.endsWith(`/${symbol}`));
  const start = (u: URL) => new Date(Number(u.searchParams.get("period1")) * 1000).toISOString().slice(0, 10);
  assert.deepEqual(calls(priced).map(start), ["2025-03-05", "2020-01-01"],
    "incremental history, then splits over the full history, once for the shared listing");
  assert.deepEqual(calls(unpriced).map(start), ["2020-01-01", "2020-01-01"]);
});
