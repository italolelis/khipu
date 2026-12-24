import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { toWire } from "@/api/handlers/net-worth";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import type { NetWorthData } from "@/services/net-worth";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";

/* ---------------------------------------------------------------------------
   `GET /net-worth` (khipu-private#242). Through `callApi`, so every response is also checked
   against the spec. What is proved: the figure is KNOWN or WITHHELD everywhere
   (the whole body is walked for null, NaN, Infinity, undefined and an empty
   reason), a withheld figure names its condition, every amount carries its
   currency, a derived balance states its provenance, and cost basis and market
   value are two fields. Invented values only.
--------------------------------------------------------------------------- */

async function user() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `nw-${scope.userId}@example.invalid` });
  return scope;
}
const bearer = async (scope: ReturnType<typeof scopeFor>, permissions: Permission[]) =>
  ({ authorization: `Bearer ${(await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "t", permissions })).secret}` });

type Fig = { status: string; value?: { amount: number; currency: string } | number; reason?: string; provenance?: string };

test("WITH NOTHING RECORDED, EVERY TOTAL IS WITHHELD AND SAYS WHY, NEVER ZERO OR NULL", async () => {
  const scope = await user();
  const r = await callApi("GET", "/api/net-worth", { headers: await bearer(scope, ["khipu.accounts.read"]) });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const b = r.body as Record<string, Fig | unknown[]>;
  for (const k of ["net", "assets", "liabilities", "liquid", "investments_cost_basis", "investments_market_value", "property", "pensions", "leverage_ratio"]) {
    const f = b[k] as Fig;
    assert.equal(f.status, "WITHHELD", k);
    assert.match(f.reason ?? "", /nothing is recorded yet/, k);
  }
});

test("A RECORDED ACCOUNT GIVES KNOWN FIGURES WITH CURRENCY, AND AN ACCOUNT WITH NO RATE IS NAMED AS EXCLUDED", async () => {
  const scope = await user();
  const eur = await scope.store.accounts.create({
    sourceKey: `manual-eur-${scope.userId}`, name: "Everyday", institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.balances.record({ accountId: eur.id, date: "2026-01-02", balance: 1234.5 });
  const chf = await scope.store.accounts.create({
    sourceKey: `manual-chf-${scope.userId}`, name: "Swiss", institution: null, kind: "checking", currency: "CHF",
  });
  await scope.store.balances.record({ accountId: chf.id, date: "2026-01-02", balance: 200 });

  const r = await callApi("GET", "/api/net-worth", { headers: await bearer(scope, ["khipu.read"]) });
  assertNoHoles(r.body);
  const b = r.body as { net: Fig; liquid: Fig; leverage_ratio: Fig; investments_cost_basis: Fig; investments_market_value: Fig;
    excluded: { name: string; balance: { amount: number; currency: string } }[]; base_currency: string };
  assert.equal(b.net.status, "KNOWN");
  assert.deepEqual(b.net.value, { amount: 1234.5, currency: "EUR" });
  assert.equal(b.net.provenance, "DERIVED");
  assert.equal(b.liquid.provenance, "DERIVED");
  assert.equal(b.base_currency, "EUR");
  // Cost basis and market value are two fields, and a book with no positions has both.
  assert.equal(b.investments_cost_basis.status, "KNOWN");
  assert.equal(b.investments_market_value.status, "KNOWN");
  // Debt over no assets would read as "no debt"; here there ARE assets and no liabilities.
  assert.equal(b.leverage_ratio.value, 0);
  assert.equal(b.leverage_ratio.provenance, "DERIVED");
  assert.deepEqual(b.excluded, [{ name: "Swiss", balance: { amount: 200, currency: "CHF" } }]);
});

test("AN ACCOUNT WITH NO KNOWN BALANCE IS NAMED IN `unvalued`, NOT SUMMED AS A ZERO", async () => {
  const scope = await user();
  const known = await scope.store.accounts.create({
    sourceKey: `manual-k-${scope.userId}`, name: "Known", institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.balances.record({ accountId: known.id, date: "2026-01-02", balance: 300 });
  await scope.store.accounts.create({
    sourceKey: `manual-u-${scope.userId}`, name: "Unknown", institution: null, kind: "checking", currency: "EUR",
  });

  const r = await callApi("GET", "/api/net-worth", { headers: await bearer(scope, ["khipu.accounts.read"]) });
  assertNoHoles(r.body);
  const b = r.body as { net: Fig; unvalued: { name: string; reason: string }[]; derived: unknown[]; excluded: unknown[] };
  assert.deepEqual(b.net.value, { amount: 300, currency: "EUR" });
  assert.deepEqual(b.unvalued.map((u) => u.name), ["Unknown"]);
  assert.ok(b.unvalued[0].reason.length > 0, "a gap says why");
  assert.deepEqual([b.derived, b.excluded], [[], []]);
});

test("A TOKEN WITHOUT THE PERMISSION IS REFUSED, AND NOBODY READS ANOTHER USER'S WORTH", async () => {
  const alice = await user();
  const bob = await user();
  const a = await alice.store.accounts.create({
    sourceKey: `manual-a-${alice.userId}`, name: "Alice", institution: null, kind: "checking", currency: "EUR",
  });
  await alice.store.balances.record({ accountId: a.id, date: "2026-01-02", balance: 999 });

  assert.equal((await callApi("GET", "/api/net-worth", { headers: await bearer(alice, ["khipu.goals.read"]) })).status, 403);
  assert.equal((await callApi("GET", "/api/net-worth")).status, 401);
  const r = await callApi("GET", "/api/net-worth", { headers: await bearer(bob, ["khipu.accounts.read"]) });
  assert.equal((r.body as { net: Fig }).net.status, "WITHHELD");
});

/* The mapper, on a domain value the store cannot easily produce: a derived balance, an
   unpriced position, a pension, and nothing to measure debt against. */
const domain = (over: Partial<NetWorthData["netWorth"]> = {}, empty = false): NetWorthData => ({
  currency: "EUR", empty,
  data: {} as NetWorthData["data"],
  netWorth: {
    liquid: 1000, investments: 5000, property: 0, pensions: 300, assets: 6300, liabilities: 1260,
    net: 5040, leverageRatio: 20, unconvertible: [], unvalued: [], derived: [
      { name: "Broker cash", currency: "EUR", balance: 700, bucket: "investments" },
    ],
    investmentsMarketValue: null, unpricedPositions: 2,
    investmentsValue: 5400, brokerCash: 700, costUnknownPositions: [], investmentsBasis: "mixed", costFallbackPositions: ["A", "B"],
    stalePositions: [], oldestPriceDate: undefined, ...over,
  },
});

test("COMPUTED TOTALS ARE DERIVED AND NAME THE DERIVED BALANCES THEY INCLUDE", () => {
  const w = toWire(domain());
  assertNoHoles(w);
  const d = (f: unknown) => (f as { provenance?: string; derived_from?: string[] });
  assert.deepEqual([d(w.net).provenance, d(w.net).derived_from], ["DERIVED", ["Broker cash"]]);
  assert.equal(d(w.investments_cost_basis).provenance, "DERIVED");
  assert.equal(d(w.liquid).provenance, "DERIVED");
  assert.equal(d(w.pensions).provenance, "DERIVED");
  assert.ok(d(w.liquid).derived_from?.length);
  assert.ok(!d(w.liquid).derived_from?.includes("Broker cash"));
  assert.deepEqual(w.derived, [{ name: "Broker cash", balance: { amount: 700, currency: "EUR" } }]);
});

test("MARKET VALUE WAITS FOR EVERY POSITION TO BE PRICED, AND SAYS HOW MANY ARE NOT", () => {
  const w = toWire(domain());
  assert.deepEqual(w.investments_market_value, {
    status: "WITHHELD",
    reason: "2 of the invested positions have no market price, so a market value would set part-priced holdings against a full cost basis",
  });
  assert.equal((w.investments_cost_basis as Fig).status, "KNOWN");
  assert.equal(
    (toWire(domain({ investmentsMarketValue: 5400, unpricedPositions: 0 })).investments_market_value as Fig).status, "KNOWN",
  );
});

test("INVESTMENTS VALUE IS THE FIGURE NET WORTH COUNTS, AND THE BASIS SAYS WHETHER IT IS MIXED", () => {
  const mixed = toWire(domain());
  assertNoHoles(mixed);
  assert.deepEqual(mixed.investments_value, { status: "KNOWN", value: { amount: 5400, currency: "EUR" }, provenance: "DERIVED", derived_from: ["Broker cash"] });
  assert.equal(mixed.investments_basis, "MIXED");
  assert.equal(toWire(domain({ investmentsBasis: "market" })).investments_basis, "MARKET");
  assert.equal((toWire(domain({}, true)).investments_value as Fig).status, "WITHHELD");
});

test("LEVERAGE OVER NO ASSETS IS WITHHELD, NOT ZERO; AND NaN FROM THE DOMAIN NEVER REACHES THE WIRE", () => {
  const none = toWire(domain({ assets: 0, leverageRatio: 0 }));
  assert.deepEqual(none.leverage_ratio, { status: "WITHHELD", reason: "there are no assets to measure debt against" });
  const broken = toWire(domain({ net: NaN, liquid: Infinity }));
  assertNoHoles(broken);
  assert.equal((broken.net as Fig).status, "WITHHELD");
  assert.equal((broken.liquid as Fig).status, "WITHHELD");
});

test("A COST NOBODY KNOWS IS NOT IN THE COST BASIS", () => {
  const some = toWire(domain({ costUnknownPositions: ["BTC"] })).investments_cost_basis as Fig & { derived_from?: string[] };
  assert.equal(some.status, "KNOWN");
  assert.match(some.derived_from?.join() ?? "", /excludes BTC/);
  const none = toWire(domain({ investments: null, costUnknownPositions: ["BTC"] }));
  assertNoHoles(none);
  assert.equal((none.investments_cost_basis as Fig).status, "WITHHELD");
});
