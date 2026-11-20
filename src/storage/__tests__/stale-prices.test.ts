import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";

test("stale prices count only this user's current positive holdings", async () => {
  const owner = scopeFor(randomUUID());
  const neighbour = scopeFor(randomUUID());
  await owner.store.users.ensure({ name: "Owner" });
  await neighbour.store.users.ensure({ name: "Neighbour" });
  const tag = randomUUID().toUpperCase();
  const ids = [ `HELD-${tag}`, `CLOSED-${tag}`, `ZERO-${tag}` ];
  for (const id of ids) {
    await owner.shared.securities.upsert({ id, isin: id, name: id, assetClass: null });
    await owner.shared.securities.resolve(id, {
      symbol: id, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2020-01-01",
    });
    await owner.shared.prices.record(id, [{ date: "2020-01-01", close: 10 }], "EUR");
  }
  await owner.store.holdings.replace([], [
    { accountId: null, name: ids[0]!, isin: ids[0]!, value: 10, shares: 1 },
    { accountId: null, name: ids[2]!, isin: ids[2]!, value: 0, shares: 0 },
  ]);
  await neighbour.store.holdings.replace([], [{ accountId: null, name: ids[1]!, isin: ids[1]!, value: 10, shares: 1 }]);
  assert.equal(await owner.store.reports.stalePrices("2020-01-02"), 1);
  assert.equal(await neighbour.store.reports.stalePrices("2020-01-02"), 1);
});
