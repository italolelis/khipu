import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { syncSecurities } from "@/lib/prices/sync";
import { PROVIDERS } from "@/lib/prices/registry";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { liveFeed } from "@/services/prices";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";

/* ---------------------------------------------------------------------------
   SECURITIES, THE BENCHMARK AND LIVE PRICES OVER HTTP (khipu-private#251), through `callApi`.

   NOTHING HERE REACHES THE NETWORK, and that is checked rather than hoped: the
   provider's `quote` and the live feed's two calls are replaced before any
   request is made, and a test that would have used the real one fails on the
   replacement's own assertion instead. What is proved:

     - an instrument is listed for the reader who holds it and for nobody else,
       although the table behind it is shared by every reader;
     - a symbol correction is verified at the provider before it is stored, a
       refusal stores nothing, a dry run stores nothing, a real one is audited;
     - a price comes with the currency its LISTING quotes in, and is withheld
       where that is unknown;
     - a feed that does not answer is 502 `upstream-unavailable`, not an empty
       portfolio.
--------------------------------------------------------------------------- */

const READ: Permission[] = ["khipu.portfolio.read"];
const WRITE: Permission[] = ["khipu.portfolio.read", "khipu.portfolio.write"];

async function user(label: string) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `${label}-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: `${label}-${scope.userId}`, name: "Broker", institution: null, kind: "brokerage", currency: "EUR",
  });
  return { scope, accountId: account.id };
}

const bearer = async (scope: Scope, permissions: Permission[]) => {
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { headers: { authorization: `Bearer ${t.secret}` }, tokenId: t.id };
};

/** An ISIN nobody else's test uses: `securities` is shared by every test file in the run. */
const isin = () => `XS${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}`;

async function holdIsin(scope: Scope, accountId: string, id: string, name: string, shares = 10) {
  await scope.store.holdings.replace([accountId], [{
    accountId, name, value: 500, shares, isin: id, assetClass: "equity",
  }]);
  await syncSecurities(scope);
}

const PAT = async (scope: Scope) => (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

type Sec = {
  id: string; name: string; symbol?: string; currency?: string; manual_symbol: boolean;
  last_price: { status: string; reason?: string; value?: { amount: number; currency: string } };
};

/* -------------------------------- securities -------------------------------- */

test("AN INSTRUMENT IS LISTED FOR WHO HOLDS IT, THOUGH THE TABLE IS SHARED, AND ITS PRICE SAYS WHY IT IS MISSING", async () => {
  const alice = await user("sa");
  const bob = await user("sb");
  const id = isin();
  await holdIsin(alice.scope, alice.accountId, id, "Alices Instrument");
  const { headers } = await bearer(alice.scope, READ);

  const r = await callApi("GET", "/api/securities", { headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const b = r.body as { items: Sec[]; coverage: { resolved: number; total: number } };
  const mine = b.items.find((s) => s.id === id)!;
  assert.ok(mine, "the instrument the reader holds");
  assert.equal(mine.manual_symbol, false);
  assert.ok(!("symbol" in mine), "no listing has been resolved, and none is invented");
  assert.equal(mine.last_price.status, "WITHHELD");
  assert.match(mine.last_price.reason!, /no listing has been resolved/);
  assert.deepEqual(b.coverage, { resolved: 0, total: b.items.length });

  // PRECONDITION: the shared table does hold Alice's instrument, so Bob's not seeing it is the narrowing.
  assert.ok((await bob.scope.shared.securities.list()).some((x) => x.id === id));
  const seen = await callApi("GET", "/api/securities", { headers: (await bearer(bob.scope, READ)).headers });
  assert.ok(!JSON.stringify(seen.body).includes("Alices Instrument"), "Bob must not see Alice's instruments");
});

/* ------------------------------ the symbol write ---------------------------- */

test("A SYMBOL CORRECTION IS VERIFIED, THEN STORED; A DRY RUN AND A REFUSAL STORE NOTHING; THE REAL ONE IS AUDITED", async () => {
  const { scope, accountId } = await user("sy");
  const id = isin();
  await holdIsin(scope, accountId, id, "Corrected Instrument");
  const { headers, tokenId } = await bearer(scope, WRITE);
  const quote = mock.method(PROVIDERS[0]!, "quote", async (symbol: string) =>
    symbol === "GOOD.DE" ? { symbol, price: 12.5, currency: "EUR", asOf: "2026-01-02" } : null);
  try {
    // Refused: the provider has no data for it. Nothing stored, nothing logged.
    const bad = await callApi("PUT", `/api/securities/${id}/symbol`, { headers, json: { symbol: "NOPE.XX" } });
    assert.equal(bad.status, 422);
    assert.match((bad.body as { detail: string }).detail, /NOPE\.XX returns no data/);
    assert.deepEqual(await scope.store.securityOverrides.list(), []);

    const dry = await callApi("PUT", `/api/securities/${id}/symbol?dry_run=true`, { headers, json: { symbol: "GOOD.DE" } });
    assert.equal(dry.status, 200);
    assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
    assert.deepEqual(await scope.store.securityOverrides.list(), [], "a preview stores nothing");
    assert.equal((await PAT(scope)).length, 0);

    const real = await callApi("PUT", `/api/securities/${id}/symbol`, { headers, json: { symbol: " GOOD.DE " } });
    assert.equal(real.status, 200);
    assert.deepEqual(real.body, { id, manual_symbol: true, message: "GOOD.DE — 12.5 EUR" });
    assert.deepEqual((await scope.store.securityOverrides.list()).map((o) => [o.securityId, o.symbol]), [[id, "GOOD.DE"]]);
    assert.deepEqual((await PAT(scope)).map((r) => [r.actor, r.actorId, r.operation, r.target]),
      [["PAT", tokenId, "setSecuritySymbol", `security:${id}`]]);

    const listed = (await callApi("GET", "/api/securities", { headers })).body as { items: Sec[] };
    const row = listed.items.find((s) => s.id === id)!;
    assert.deepEqual([row.symbol, row.manual_symbol], ["GOOD.DE", true]);

    assert.equal((await callApi("DELETE", `/api/securities/${id}/symbol?dry_run=true`, { headers })).status, 200);
    assert.equal((await scope.store.securityOverrides.list()).length, 1, "a dry-run clear clears nothing");
    assert.equal((await callApi("DELETE", `/api/securities/${id}/symbol`, { headers })).status, 200);
    assert.deepEqual(await scope.store.securityOverrides.list(), []);
    assert.ok(quote.mock.callCount() >= 2, "the provider was asked, and it was the stub");
  } finally {
    quote.mock.restore();
  }
});

test("AN INSTRUMENT THE TOKEN'S OWNER DOES NOT HOLD IS NOT FOUND, AND NO OVERRIDE IS CREATED FOR IT", async () => {
  const alice = await user("so");
  const bob = await user("sp");
  const id = isin();
  await holdIsin(alice.scope, alice.accountId, id, "Alices Instrument");
  const quote = mock.method(PROVIDERS[0]!, "quote", async (symbol: string) =>
    ({ symbol, price: 1, currency: "EUR", asOf: "2026-01-02" }));
  try {
    const { headers } = await bearer(bob.scope, WRITE);
    assert.equal((await callApi("PUT", `/api/securities/${id}/symbol`, { headers, json: { symbol: "GOOD.DE" } })).status, 404);
    assert.equal((await callApi("DELETE", `/api/securities/${id}/symbol`, { headers })).status, 404);
    assert.deepEqual(await bob.scope.store.securityOverrides.list(), []);
    assert.equal((await PAT(bob.scope)).length, 0);
    assert.equal(quote.mock.callCount(), 0, "refused before the provider was asked");
  } finally {
    quote.mock.restore();
  }
  assert.equal((await callApi("PUT", `/api/securities/${id}/symbol`, {
    headers: (await bearer(alice.scope, READ)).headers, json: { symbol: "GOOD.DE" },
  })).status, 403);
});

/* -------------------------------- benchmark --------------------------------- */

test("THE BENCHMARK: A DRY RUN STORES NOTHING, THE REAL ONE IS STORED PER READER AND AUDITED", async () => {
  const alice = await user("ba");
  const bob = await user("bb");
  const { headers, tokenId } = await bearer(alice.scope, WRITE);
  const pick = { symbol: "TEST251.DE", label: "Test index" };

  const before = (await callApi("GET", "/api/benchmark", { headers })).body as { selected?: { symbol: string } };
  const dry = await callApi("PUT", "/api/benchmark?dry_run=true", { headers, json: pick });
  assert.deepEqual(dry.body, { ...pick, message: "Comparing against Test index.", dry_run: true });
  assert.equal(await alice.scope.store.settings.get("portfolio.benchmark"), undefined, "a preview stores nothing");

  const real = await callApi("PUT", "/api/benchmark", { headers, json: pick });
  assert.deepEqual(real.body, { ...pick, message: "Comparing against Test index." });
  const after = (await callApi("GET", "/api/benchmark", { headers })).body as { selected: { symbol: string; label: string } };
  assert.deepEqual(after.selected, pick);
  assert.notEqual(before.selected?.symbol, "TEST251.DE");
  assert.deepEqual((await PAT(alice.scope)).map((r) => [r.operation, r.actorId, r.target]),
    [["setBenchmark", tokenId, "benchmark:TEST251.DE"]]);

  const theirs = (await callApi("GET", "/api/benchmark", { headers: (await bearer(bob.scope, READ)).headers })).body as
    { selected?: { symbol: string } };
  assert.notEqual(theirs.selected?.symbol, "TEST251.DE", "Bob did not inherit Alice's choice");

  const empty = await callApi("PUT", "/api/benchmark", { headers, json: { symbol: "  ", label: "x" } });
  assert.equal(empty.status, 422);
});

/* ------------------------------- live prices -------------------------------- */

async function resolved(scope: Scope, accountId: string, id: string, symbol: string, shares: number) {
  await holdIsin(scope, accountId, id, "Live Instrument", shares);
  await scope.shared.securities.resolve(id, {
    symbol, currency: "EUR", exchange: "XETRA", provider: "yahoo", resolvedAt: "2026-01-02",
  });
}

test("LIVE PRICES COME FROM THE FEED, IN THE LISTING'S CURRENCY, AND THE TOTALS NAME WHAT THEY LEFT OUT", async () => {
  const { scope, accountId } = await user("lv");
  const id = isin();
  const symbol = `LV${id.slice(2, 8)}.DE`;
  await resolved(scope, accountId, id, symbol, 4);
  const asked: string[] = [];
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async (s: string) => { asked.push(s); return "EUR"; });
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async (symbols: string[]) =>
    Object.fromEntries(symbols.map((s) => [s, {
      points: [{ t: "2026-01-02T09:00:00.000Z", close: 20 }, { t: "2026-01-02T10:00:00.000Z", close: 25 }],
      previousClose: 19,
      session: { start: "2026-01-02T08:00:00.000Z", end: "2026-01-02T16:30:00.000Z" },
    }])));
  try {
    const { headers } = await bearer(scope, READ);
    const r = await callApi("GET", "/api/live-prices?range=DAY", { headers });
    assert.equal(r.status, 200);
    assertNoHoles(r.body);
    const b = r.body as {
      range: string; base_currency: string; items: Array<{
        security_id: string; quantity: number; cost_basis: { amount: number };
        previous_close: { value: { amount: number } };
        points: Array<{ price: { amount: number; currency: string }; market_value: { amount: number; currency: string } }>;
        session: { start: string };
      }>;
      market_value: { value: { amount: number; currency: string } }; previous_close: { value: { amount: number } };
      excluded: unknown[]; coins: number;
    };
    assert.equal(b.range, "DAY");
    assert.deepEqual(asked, [symbol]);
    const item = b.items[0]!;
    assert.deepEqual([item.security_id, item.quantity, item.cost_basis.amount], [id, 4, 500]);
    // 4 shares at 20 and then 25: priced in EUR, valued in EUR. Worked by hand.
    assert.deepEqual(item.points.map((p) => [p.price.amount, p.price.currency, p.market_value.amount]),
      [[20, "EUR", 80], [25, "EUR", 100]]);
    assert.equal(item.previous_close.value.amount, 76);
    assert.ok(item.session.start);
    assert.deepEqual(b.market_value.value, { amount: 100, currency: "EUR" });
    assert.equal(b.previous_close.value.amount, 76);
    assert.deepEqual([b.excluded, b.coins], [[], 0]);
    assert.ok(fetchSpark.mock.callCount() >= 1);

    // Another reader's holdings are not priced for this one.
    const other = await user("lw");
    asked.length = 0;
    const theirs = await callApi("GET", "/api/live-prices", { headers: (await bearer(other.scope, READ)).headers });
    const tb = theirs.body as { items: unknown[]; market_value: { status: string; reason: string } };
    assert.deepEqual(tb.items, []);
    assert.equal(tb.market_value.status, "WITHHELD");
    assert.deepEqual(asked, [], "nothing of the first reader's was looked up");
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
});

test("A POSITION WHOSE QUOTE CURRENCY CANNOT BE READ IS NAMED AS EXCLUDED, NOT PRICED IN THE WRONG CURRENCY", async () => {
  const { scope, accountId } = await user("lx");
  const id = isin();
  await resolved(scope, accountId, id, `LX${id.slice(2, 8)}.DE`, 2);
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async () => null);
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async () => ({}));
  try {
    const r = await callApi("GET", "/api/live-prices", { headers: (await bearer(scope, READ)).headers });
    assert.equal(r.status, 200);
    assertNoHoles(r.body);
    const b = r.body as { items: unknown[]; excluded: Array<{ name: string; reason: string }>; market_value: { status: string } };
    assert.deepEqual(b.items, []);
    assert.deepEqual(b.excluded, [{ name: "Live Instrument", reason: "its quote currency could not be read" }]);
    assert.equal(b.market_value.status, "WITHHELD");
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
});

test("A FEED THAT DOES NOT ANSWER IS 502 upstream-unavailable, AND AN UNKNOWN RANGE IS 400 BEFORE ANY WORK", async () => {
  const { scope, accountId } = await user("ly");
  const id = isin();
  await resolved(scope, accountId, id, `LY${id.slice(2, 8)}.DE`, 2);
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async () => "EUR");
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async () => { throw new Error("spark 429"); });
  try {
    const { headers } = await bearer(scope, READ);
    const down = await callApi("GET", "/api/live-prices", { headers });
    assert.equal(down.status, 502);
    const p = down.body as { type: string; detail: string };
    assert.equal(p.type, "https://khipu.money/problems/upstream-unavailable");
    assert.match(p.detail, /the price feed did not answer \(spark 429\)/);

    quoteCurrency.mock.resetCalls();
    const bad = await callApi("GET", "/api/live-prices?range=DECADE", { headers });
    assert.equal(bad.status, 400);
    assert.equal(quoteCurrency.mock.callCount(), 0, "refused before the feed was asked");
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
});
