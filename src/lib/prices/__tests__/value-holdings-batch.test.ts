import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { globalScope, scopeFor } from "@/lib/scope";
import { valueHoldings } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   One valuation over a mix of holdings (#136): priced, never priced, and priced
   against a manual figure. The closes come from ONE read, and each holding still
   gets its own.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
const shared = globalScope().shared;
await scope.store.users.ensure({ email: `value-batch-${randomUUID()}@example.invalid` });
const account = await scope.store.accounts.create({
  name: "Depot", institution: "test", kind: "brokerage", currency: "EUR",
});

const tag = randomUUID().slice(0, 8);
const fund = (n: string) => `Batch fund ${tag} ${n}`;

for (const n of ["priced", "unpriced", "manual"]) {
  const id = `name:${fund(n).toLowerCase()}`;
  await shared.securities.upsert({ id, isin: null, name: fund(n), assetClass: null });
  await shared.securities.resolve(id, {
    symbol: `VB${tag}${n}`, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-06-01",
  });
}
await shared.prices.record(`VB${tag}priced`, [{ date: "2024-06-01", close: 100 }, { date: "2024-06-02", close: 0 }], "EUR");
await shared.prices.record(`VB${tag}manual`, [{ date: "2024-06-01", close: 50 }], "EUR");
await scope.store.holdings.replace([account.id], [
  { accountId: account.id, name: fund("priced"), value: 0, shares: 10 },
  { accountId: account.id, name: fund("unpriced"), value: 0, shares: 10 },
  {
    accountId: account.id, name: fund("manual"), value: 0, shares: 10,
    marketValue: 900, marketValueSource: "manual",
  },
]);

test("PRICED, UNPRICED AND MANUAL HOLDINGS EACH KEEP THEIR OWN ANSWER, FROM ONE PRICE READ", async () => {
  let selects = 0;
  let restore = () => {};
  if (adapter === "postgres") {
    const pg = (await import("pg")).default as unknown as { Client: { prototype: { query: unknown } } };
    const proto = pg.Client.prototype as { query: (...args: unknown[]) => unknown };
    const original = proto.query;
    proto.query = function (...args: unknown[]) {
      const first = args[0] as string | { text?: string } | undefined;
      const text = typeof first === "string" ? first : first?.text ?? "";
      if (/\bfrom\s+"?prices"?/i.test(text)) selects++;
      return original.apply(this, args as never);
    };
    restore = () => { proto.query = original; };
  }

  let result;
  try {
    result = await valueHoldings(scope);
  } finally {
    restore();
  }

  const held = new Map((await scope.store.holdings.list()).map((h) => [h.name, h]));
  assert.equal(held.get(fund("priced"))!.marketValue, 1000);
  assert.equal(held.get(fund("priced"))!.marketValueAsOf, "2024-06-01");
  assert.equal(held.get(fund("unpriced"))!.marketValue, null, "never priced is not zero");
  assert.equal(held.get(fund("manual"))!.marketValue, 900, "a manual figure outranks a fed price");
  assert.deepEqual(result.conflicts.map((c) => [c.name, c.manual, c.computed]), [[fund("manual"), 900, 500]]);
  assert.equal(result.valued, 1);
  if (adapter === "postgres") assert.equal(selects, 1, "one price read for the whole valuation");
});
