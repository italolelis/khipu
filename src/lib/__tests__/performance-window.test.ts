import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   THE PERFORMANCE ANALYSIS TAKES AN END DATE (#156).

   Wrapped measures 1 January to the Wrapped cutoff, and a reader may wrap in
   January, so "the year's return" cannot mean "up to today". `to` ends the walk:
   no price, trade or dividend after it reaches any figure. Without it the walk
   ends today exactly as it always has, which the second test pins — every caller
   before Wrapped passes no `to`.

   ONE INSTRUMENT IN EUROS, ROUND CLOSES, so each return is checkable in one's
   head: bought at 100, worth 120 at the end of June, 60 from the day after the
   cutoff. A second purchase lands after the cutoff too, so a walk that ignored
   `to` would also count money paid in after it.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
const shared = globalScope().shared;
await scope.store.users.ensure({ email: `perfto-${scope.userId}@example.invalid` });
const account = await scope.store.accounts.create({
  sourceKey: `perfto-${scope.userId}`, name: "Broker", kind: "brokerage", currency: "EUR",
});

/* Unique per run: `securities` and `prices` are global to the shared test store. */
const SECURITY = `TEST-PERFTO-${scope.userId.slice(0, 8)}`;
const SYMBOL = `PERFTO${scope.userId.slice(0, 6)}.TEST`;
await shared.securities.upsert({ id: SECURITY, isin: null, name: "End-date test fund", assetClass: null });
await shared.securities.resolve(SECURITY, {
  symbol: SYMBOL, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2025-06-02",
});
await shared.prices.record(SYMBOL, [
  { date: "2025-06-02", close: 100 },
  { date: "2026-06-30", close: 120 },
  { date: "2026-12-23", close: 60 },
], "EUR");

const trade = (date: string, amount: number, quantity: number, n: number) => scope.store.transactions.create({
  accountId: account.id, date, amount, currency: "EUR", description: `Buy ${SECURITY}`,
  externalId: `perfto-${n}`, securityId: SECURITY, quantity,
});
await trade("2025-06-02", -1000, 10, 0);
await trade("2026-12-23", -600, 10, 1);

test("A RETURN THAT ENDS AT `to`: the walk stops there, and nothing after it is counted", async () => {
  const p = await analysePerformance(scope, { from: "2025-12-31", to: "2026-12-22" });
  assert.ok(p);
  assert.equal(p.points.at(-1)!.date, "2026-12-22");
  assert.equal(p.points[0]!.date, "2025-12-31");
  assert.ok(Math.abs(p.twr - 20) < 1e-9, `100 → 120 is 20%, got ${p.twr}`);
  assert.equal(p.currentValue, 1200, "ten shares at 120 on the end date");
  assert.equal(p.totalInvested, 1000, "the purchase after `to` is not money paid in yet");
  /* The only flow inside the window is the closing value, so there is no
     money-weighted rate to solve for. Counting the later purchase would give it one. */
  assert.ok("withheld" in p.mwr, "a purchase after `to` reached the XIRR flows");
});

test("WITHOUT `to` THE WALK ENDS TODAY, as it did before the option existed", async () => {
  const p = await analysePerformance(scope, { from: "2025-12-31" });
  assert.ok(p);
  assert.equal(p.points.at(-1)!.date, new Date().toISOString().slice(0, 10));
  // 100 → 60, the later purchase made at 60 and so moving nothing.
  assert.ok(Math.abs(p.twr - -40) < 1e-9, `got ${p.twr}`);
  assert.equal(p.totalInvested, 1600);
});
