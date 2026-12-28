import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { REFUSALS_SHOWN } from "@/lib/lots";
import { scopeFor, type Scope } from "@/lib/scope";
import { sessionContext, systemContext, type Permission } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";
import { createToken } from "@/services/tokens";
import { loadDemo } from "../../../scripts/demo/load";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";

/* ---------------------------------------------------------------------------
   REALISED GAINS OVER HTTP (#199). What is proved:

     - the sales, the per-year breakdown and the totals are the Realised tab's,
       for the demo household;
     - totals are of the FILTERED set, not of the page;
     - a trade the ledgers cannot cost is reachable however many there are (the
       tab's cap of 25 is a display limit), with its reason, and its gain is
       WITHHELD rather than zero.

   Invented values only, and nothing here reaches the network.
--------------------------------------------------------------------------- */

type Fig = { status: string; reason?: string; derived_from?: string[]; value?: { amount: number } };
type Sale = {
  security_id: string; name: string; sold_on: string; quantity: number;
  proceeds: { amount: number }; cost_basis: { amount: number }; gain: { amount: number };
};
type Gains = {
  items: Sale[]; next?: string; count: number; refused_trades: number; transferred_out: number; year?: number;
  totals: { proceeds: Fig; cost_basis: Fig; gain: Fig };
  periods: Array<{ year: number; sales: number; refused_trades: number; transferred_out: number; proceeds: Fig; cost_basis: Fig; gain: Fig }>;
};
type Refused = {
  items: Array<{ on: string; kind: string; quantity: number; reason: string; gain: Fig }>;
  next?: string; count: number;
};

async function user() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rg-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: `rg-${scope.userId}`, name: "Broker", institution: null, kind: "brokerage", currency: "EUR",
  });
  return { scope, accountId: account.id };
}

const bearer = async (scope: Scope, permissions: Permission[] = ["khipu.portfolio.read"]) => ({
  authorization: `Bearer ${(await createToken(sessionContext(scope), {
    signIn: { auth: "off" }, name: "agent", permissions,
  })).secret}`,
});

async function trade(scope: Scope, accountId: string, securityId: string, date: string, quantity: number, amount: number) {
  await scope.store.transactions.create({
    accountId, date, amount, currency: "EUR", description: `Trade ${securityId}`,
    externalId: `rg-${securityId}-${date}-${quantity}`, securityId, quantity,
  });
}

async function get<T>(path: string, headers: Record<string, string>): Promise<T> {
  const r = await callApi("GET", path, { headers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assertNoHoles(r.body);
  return r.body as T;
}

test("THE DEMO HOUSEHOLD'S REALISED GAINS ARE THE REALISED TAB'S", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rg-demo-${scope.userId}@example.invalid` });
  const ctx = systemContext(scope);
  await loadDemo(ctx, { today: new Date().toISOString().slice(0, 10) });

  const tab = (await getPortfolioPage(ctx, { reading: "realised", params: {} })).realised!;
  assert.ok(tab.total > 0, "the fixture sells something, or this compares nothing");
  const api = await get<Gains>("/api/realised-gains?limit=200", await bearer(scope));

  assert.equal(api.count, tab.total);
  assert.equal(api.refused_trades, tab.refused.total);
  assert.deepEqual(
    api.items.slice(0, tab.rows.length).map((s) => [s.sold_on, s.security_id, s.proceeds.amount, s.cost_basis.amount, s.gain.amount]),
    tab.rows.map((s) => [s.date, s.securityId, s.proceeds, s.cost, s.gain]),
  );
  assert.deepEqual(
    [api.totals.proceeds.value!.amount, api.totals.cost_basis.value!.amount, api.totals.gain.value!.amount],
    [tab.proceeds, tab.cost, tab.net],
  );
  assert.deepEqual(
    api.periods.map((p) => [p.year, p.sales, p.refused_trades, p.gain.value?.amount]),
    tab.years.map((y) => [y.year, y.sales, y.refused, y.net]),
  );
});

test("TOTALS ARE OF THE FILTERED SET, NEVER THE PAGE", async () => {
  const { scope, accountId } = await user();
  await trade(scope, accountId, "AAA", "2023-01-10", 10, -100);
  await trade(scope, accountId, "AAA", "2024-02-01", -1, 15);
  await trade(scope, accountId, "AAA", "2025-02-01", -2, 30);
  await trade(scope, accountId, "AAA", "2025-03-01", -3, 24);
  const headers = await bearer(scope);

  const first = await get<Gains>("/api/realised-gains?year=2025&limit=1", headers);
  assert.equal(first.year, 2025);
  assert.equal(first.count, 2);
  assert.deepEqual(first.items.map((s) => [s.sold_on, s.gain.amount]), [["2025-03-01", -6]]);
  assert.deepEqual(
    [first.totals.proceeds.value!.amount, first.totals.cost_basis.value!.amount, first.totals.gain.value!.amount],
    [54, 50, 4],
  );
  assert.deepEqual(first.periods.map((p) => [p.year, p.sales, p.gain.value!.amount]), [[2025, 2, 4], [2024, 1, 5]]);

  const second = await get<Gains>(first.next!, headers);
  assert.deepEqual(second.items.map((s) => s.sold_on), ["2025-02-01"]);
  assert.deepEqual(second.totals, first.totals);
  assert.equal(second.next, undefined);

  const other = await callApi("GET", first.next!.replace("year=2025", "year=2024"), { headers });
  assert.equal(other.status, 400, "a cursor belongs to the filter it was issued for");
});

test("EVERY TRADE THAT CANNOT BE COSTED IS REACHABLE WITH ITS REASON, AND IS NEVER A ZERO", async () => {
  const { scope, accountId } = await user();
  const many = REFUSALS_SHOWN + 5;
  for (let i = 1; i <= many; i++) {
    await trade(scope, accountId, "GHOST", `2024-03-${String(i).padStart(2, "0")}`, -1, 10);
  }
  const headers = await bearer(scope);

  const gains = await get<Gains>("/api/realised-gains", headers);
  assert.equal(gains.count, 0);
  assert.equal(gains.refused_trades, many);
  for (const f of [gains.totals.gain, gains.totals.cost_basis, gains.totals.proceeds, gains.periods[0]!.gain]) {
    assert.equal(f.status, "WITHHELD");
    assert.match(f.reason!, /no sale here could be accounted for/);
  }

  const seen: Refused["items"] = [];
  let path: string | undefined = "/api/refused-trades?limit=10";
  while (path) {
    const page: Refused = await get<Refused>(path, headers);
    assert.equal(page.count, many);
    seen.push(...page.items);
    path = page.next;
  }
  assert.equal(seen.length, many);
  assert.equal(new Set(seen.map((r) => r.on)).size, many);
  for (const r of seen) {
    assert.equal(r.kind, "UNMATCHED");
    assert.match(r.reason, /more than/);
    assert.deepEqual(r.gain, { status: "WITHHELD", reason: r.reason });
  }
  assert.equal((await get<Refused>("/api/refused-trades?year=2023", headers)).count, 0);
});

test("A TOTAL THAT LEAVES A TRADE OUT SAYS SO", async () => {
  const { scope, accountId } = await user();
  await trade(scope, accountId, "AAA", "2023-01-10", 1, -100);
  await trade(scope, accountId, "AAA", "2024-02-01", -3, 450);
  const g = await get<Gains>("/api/realised-gains", await bearer(scope));
  assert.equal(g.totals.gain.value!.amount, 50);
  assert.match(g.totals.gain.derived_from!.join(" "), /excludes 1 trade/);
});

test("A TRANSFER OUT IS NOT A SALE: its year sold nothing, and nothing in it is unaccounted for", async () => {
  const { scope, accountId } = await user();
  await trade(scope, accountId, "AAA", "2023-01-10", 5, -500);
  await trade(scope, accountId, "AAA", "2024-02-01", -2, 0);
  const headers = await bearer(scope);
  const g = await get<Gains>("/api/realised-gains", headers);
  const [year] = g.periods;
  assert.deepEqual([year!.year, year!.sales, year!.refused_trades, year!.transferred_out], [2024, 0, 1, 1]);
  assert.deepEqual([g.refused_trades, g.transferred_out], [1, 1]);
  for (const f of [year!.gain, year!.proceeds, year!.cost_basis, g.totals.gain]) {
    assert.equal(f.value?.amount, 0, "nothing was sold, which is a zero");
    assert.doesNotMatch(f.derived_from!.join(" "), /could not account for/);
  }

  /* A sale nobody can cost still withholds, and the transfer is not counted into its reason. */
  await trade(scope, accountId, "GHOST", "2024-03-01", -1, 10);
  const both = await get<Gains>("/api/realised-gains?year=2024", headers);
  assert.match(both.totals.gain.reason!, /accounted for: 1 trade is/);
  assert.deepEqual([both.refused_trades, both.transferred_out], [2, 1]);
});

test("NO TRADE HISTORY IS A GAP IN THE DATA, AND A HISTORY WITH NO SALE IS A ZERO", async () => {
  const { scope, accountId } = await user();
  const headers = await bearer(scope);
  const none = await get<Gains>("/api/realised-gains", headers);
  assert.match(none.totals.gain.reason!, /no trade history/);
  await trade(scope, accountId, "AAA", "2023-01-10", 1, -100);
  const held = await get<Gains>("/api/realised-gains", headers);
  assert.equal(held.totals.gain.value!.amount, 0);
});

test("IT NEEDS THE PORTFOLIO PERMISSION, AND ONE READER NEVER SEES ANOTHER'S SALES", async () => {
  const alice = await user();
  await trade(alice.scope, alice.accountId, "ALICE", "2023-01-10", 2, -100);
  await trade(alice.scope, alice.accountId, "ALICE", "2024-01-10", -1, 80);
  await trade(alice.scope, alice.accountId, "ALICEGHOST", "2024-01-10", -1, 80);
  const bob = await user();
  const bobs = await bearer(bob.scope);
  const wrong = await bearer(bob.scope, ["khipu.transactions.read"]);
  for (const path of ["/api/realised-gains", "/api/refused-trades"]) {
    assert.equal((await get<Refused>(path, bobs)).count, 0);
    assert.equal((await get<Refused>(path, await bearer(alice.scope))).count, 1);
    assert.equal((await callApi("GET", path, { headers: wrong })).status, 403);
    assert.equal((await callApi("GET", path)).status, 401);
  }
});
