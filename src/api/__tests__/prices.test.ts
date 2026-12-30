import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { syncSecurities } from "@/lib/prices/sync";
import { PROVIDERS } from "@/lib/prices/registry";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { liveBudget, liveFeed } from "@/services/prices";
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
    /* The change is served, not left to the client: 100 less 76, over 76. And the
       total is a line, at the items' own instants. */
    const w = r.body as unknown as Record<"change" | "change_pct", { value: unknown }> & {
      points: unknown; items: Array<Record<"change" | "change_pct", { value: unknown }>>;
    };
    for (const f of [w, w.items[0]!]) {
      assert.deepEqual(f.change.value, { amount: 24, currency: "EUR" });
      assert.ok(Math.abs((f.change_pct.value as number) - 31.578947) < 1e-5);
    }
    assert.deepEqual(w.points, [
      { at: "2026-01-02T09:00:00.000Z", market_value: { amount: 80, currency: "EUR" } },
      { at: "2026-01-02T10:00:00.000Z", market_value: { amount: 100, currency: "EUR" } },
    ]);
    assert.deepEqual([b.excluded, b.coins], [[], 0]);
    // Nothing excluded: the effective figures are the live ones.
    const e = r.body as unknown as Effective & Record<"previous_close" | "change" | "change_pct", unknown>;
    assert.deepEqual(e.effective_value.value, b.market_value.value);
    assert.deepEqual(e.effective_previous_close.value, b.previous_close.value);
    assert.deepEqual(e.effective_change.value, { amount: 24, currency: "EUR" });
    assert.deepEqual(e.effective_points.map((p) => p.effective_value.amount), [80, 100]);
    assert.ok(fetchSpark.mock.callCount() >= 1);

    // Another reader's holdings are not priced for this one.
    const other = await user("lw");
    asked.length = 0;
    const theirs = await callApi("GET", "/api/live-prices", { headers: (await bearer(other.scope, READ)).headers });
    const tb = theirs.body as { items: unknown[]; market_value: { status: string; reason: string } };
    assert.deepEqual(tb.items, []);
    assert.equal(tb.market_value.status, "WITHHELD");
    const empty = (theirs.body as Effective).effective_value;
    assert.equal(empty.status, "WITHHELD");
    assert.match(empty.reason!, /no positions are recorded yet/);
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

/* ------------------------------- live coins --------------------------------- */

type LiveBody = {
  items: Array<{
    security_id: string; symbol: string; quantity: number; session?: unknown;
    cost_basis: { amount: number }; previous_close: { value: { amount: number } };
    points: Array<{ at: string; price: { amount: number; currency: string }; market_value: { amount: number } }>;
  }>;
  market_value: { status: string; value?: { amount: number; currency: string } };
  previous_close: { value?: { amount: number } };
  excluded: Array<{ name: string; reason: string }>; coins: number;
};

/** A ticker no other test holds. */
const ticker = () => `Z${randomUUID().slice(0, 6).toUpperCase()}`;

async function holdCoins(
  scope: Scope, accountId: string,
  coins: Array<{ symbol: string; shares: number; manual?: boolean }>,
  fund?: { id: string; symbol: string },
) {
  await scope.store.holdings.replace([accountId], [
    ...coins.map((c) => ({
      accountId, name: c.symbol, value: 15, shares: c.shares, assetClass: "crypto",
      ...(c.manual ? { marketValue: 99, marketValueSource: "manual" as const } : {}),
    })),
    ...(fund ? [{ accountId, name: "Live Instrument", value: 500, shares: 4, isin: fund.id, assetClass: "equity" }] : []),
  ]);
  await syncSecurities(scope);
  if (fund) {
    await scope.shared.securities.resolve(fund.id, {
      symbol: fund.symbol, currency: "EUR", exchange: "XETRA", provider: "yahoo", resolvedAt: "2026-01-02",
    });
  }
}

/** Both feeds replaced. `down` names the ones that do not answer. */
async function withFeeds(
  down: { coins?: boolean; securities?: boolean; refused?: boolean },
  run: (asked: string[][]) => Promise<void>,
) {
  const asked: string[][] = [];
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async () => "EUR");
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async (symbols: string[]) => {
    if (down.securities) throw new Error("spark 429");
    return Object.fromEntries(symbols.map((s) => [s, {
      points: [{ t: "2026-01-02T10:00:00.000Z", close: 25 }], previousClose: 19,
    }]));
  });
  const fetchCoins = mock.method(liveFeed, "fetchCoins", async (pairs: string[]) => {
    asked.push(pairs);
    return {
      asOf: "2026-01-02T12:00:00.000Z",
      answers: Object.fromEntries(pairs.map((p) => [p,
        down.coins ? { down: "ohlc 503" }
          : down.refused ? { refused: "no live market in EUR" }
            : { bars: [{ t: "2026-01-02T11:45:00.000Z", open: 10, close: 12, through: "2026-01-02T11:45:00.000Z" }] }])),
    };
  });
  try {
    await run(asked);
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
    fetchCoins.mock.restore();
  }
}

const liveOf = async (scope: Scope) => {
  const r = await callApi("GET", "/api/live-prices", { headers: (await bearer(scope, READ)).headers });
  return { status: r.status, body: r.body as LiveBody, detail: (r.body as { detail?: string }).detail };
};

test("A HELD COIN IS PRICED BESIDE THE SECURITIES, AND THE TOTAL INCLUDES IT", async () => {
  const { scope, accountId } = await user("ca");
  const id = isin();
  const coin = ticker();
  await holdCoins(scope, accountId, [{ symbol: coin, shares: 2 }], { id, symbol: `CA${id.slice(2, 8)}.DE` });
  await withFeeds({}, async (asked) => {
    const r = await liveOf(scope);
    assert.equal(r.status, 200);
    assertNoHoles(r.body);
    assert.deepEqual(asked, [[`${coin}/EUR`]]);
    const item = r.body.items.find((i) => i.security_id === `coin:${coin}`)!;
    assert.deepEqual([item.symbol, item.quantity, item.cost_basis.amount, item.session], [`${coin}/EUR`, 2, 15, undefined]);
    assert.deepEqual(item.points.map((p) => [p.at, p.price.amount, p.price.currency, p.market_value.amount]),
      [["2026-01-02T12:00:00.000Z", 12, "EUR", 24]]);
    assert.equal(item.previous_close.value.amount, 20);
    // The fund is 4 at 25, the coin 2 at 12; before the range, 4 at 19 and 2 at 10.
    assert.deepEqual(r.body.market_value.value, { amount: 124, currency: "EUR" });
    assert.equal(r.body.previous_close.value!.amount, 96);
    assert.deepEqual([r.body.coins, r.body.excluded], [1, []]);
  });
});

test("A COIN VALUED BY HAND IS NAMED AND NOT ASKED FOR; A REFUSED ONE IS A 200 THAT SAYS SO", async () => {
  const { scope, accountId } = await user("cb");
  const [hand, odd] = [ticker(), ticker()];
  await holdCoins(scope, accountId, [{ symbol: hand, shares: 1, manual: true }, { symbol: odd, shares: 1 }]);
  await withFeeds({ refused: true }, async (asked) => {
    const r = await liveOf(scope);
    assert.equal(r.status, 200);
    assert.deepEqual(asked, [[`${odd}/EUR`]]);
    assert.deepEqual(r.body.items, []);
    assert.equal(r.body.coins, 2);
    assert.deepEqual(r.body.excluded.toSorted((a, b) => a.reason.localeCompare(b.reason)), [
      { name: odd, reason: "no live market in EUR" },
      { name: hand, reason: "valued by hand — a manual figure outranks a feed" },
    ]);
  });
});

test("THE TWO FEEDS FAIL APART, AND 502 ONLY WHEN NOTHING WAS PRICED", async () => {
  const { scope, accountId } = await user("cc");
  const id = isin();
  const coin = ticker();
  await holdCoins(scope, accountId, [{ symbol: coin, shares: 2 }], { id, symbol: `CC${id.slice(2, 8)}.DE` });
  await withFeeds({ coins: true }, async () => {
    const r = await liveOf(scope);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items.map((i) => i.security_id), [id]);
    assert.deepEqual(r.body.excluded, [{ name: coin, reason: "the price feed did not answer" }]);
  });
  await withFeeds({ securities: true }, async () => {
    const r = await liveOf(scope);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items.map((i) => i.security_id), [`coin:${coin}`]);
    assert.deepEqual(r.body.excluded, [{ name: "Live Instrument", reason: "the price feed did not answer" }]);
  });
  await withFeeds({ coins: true, securities: true }, async () => {
    const r = await liveOf(scope);
    assert.equal(r.status, 502);
    assert.match(r.detail!, /the price feed did not answer \(spark 429\)/);
  });
  const only = await user("cd");
  await holdCoins(only.scope, only.accountId, [{ symbol: ticker(), shares: 1 }]);
  await withFeeds({ coins: true }, async () => {
    const r = await liveOf(only.scope);
    assert.equal(r.status, 502);
    assert.match(r.detail!, /the price feed did not answer \(ohlc 503\)/);
  });
});

test("A COIN FAR FROM ITS STORED CLOSE IS A CONFLICT, NOT A PRICE", async () => {
  const { scope, accountId } = await user("ce");
  const coin = ticker();
  await holdCoins(scope, accountId, [{ symbol: coin, shares: 1 }]);
  await scope.shared.securities.resolve(`coin:${coin}`, {
    symbol: `${coin}EUR`, currency: "EUR", exchange: "BINANCE", provider: "binance", resolvedAt: "2026-01-02",
  });
  await scope.shared.prices.record(`${coin}EUR`, [{ date: "2026-01-02", close: 100, adjClose: 100 }], "EUR");
  await withFeeds({}, async () => {
    const r = await liveOf(scope);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items, []);
    assert.match(r.body.excluded[0]!.reason, /12\.00 EUR, disagrees with the stored close, 100\.00/);
  });
});

test("A HANGING SECURITIES FEED IS GIVEN UP ON, AND DOES NOT HOLD THE COINS", async () => {
  const { scope, accountId } = await user("cf");
  const id = isin();
  const coin = ticker();
  await holdCoins(scope, accountId, [{ symbol: coin, shares: 2 }], { id, symbol: `CF${id.slice(2, 8)}.DE` });
  const budget = liveBudget.securitiesMs;
  liveBudget.securitiesMs = 20;
  try {
    await withFeeds({}, async () => {
      const hang = mock.method(liveFeed, "fetchSpark", () => new Promise<never>(() => {}));
      try {
        const r = await liveOf(scope);
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.items.map((i) => i.security_id), [`coin:${coin}`]);
        assert.deepEqual(r.body.excluded, [{ name: "Live Instrument", reason: "the price feed did not answer" }]);
      } finally {
        hang.mock.restore();
      }
    });
  } finally {
    liveBudget.securitiesMs = budget;
  }
});

/* --------------------- the whole portfolio, live where priced --------------- */

type Money = { status: string; reason?: string; value?: { amount: number; currency: string } };
type Effective = {
  effective_value: Money; effective_previous_close: Money; effective_change: Money;
  effective_change_pct: { status: string; reason?: string; value?: number };
  effective_points: Array<{ at: string; effective_value: { amount: number; currency: string } }>;
};
type Whole = Effective & {
  market_value: Money; excluded: Array<{ name: string; reason: string }>;
  items: Array<{ security_id: string; quantity: number }>;
};

type Held = Parameters<Scope["store"]["holdings"]["replace"]>[1][number];

/** Put on a listing: 19 at the previous close, then 20 and 25. */
async function listed(scope: Scope, id: string) {
  await scope.shared.securities.resolve(id, {
    symbol: `EF${id.slice(2, 8)}.DE`, currency: "EUR", exchange: "XETRA", provider: "yahoo", resolvedAt: "2026-01-02",
  });
}

async function wholeOf(scope: Scope, range = "DAY"): Promise<Whole> {
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async () => "EUR");
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async (symbols: string[]) =>
    Object.fromEntries(symbols.map((s) => [s, {
      points: [{ t: "2026-01-02T09:00:00.000Z", close: 20 }, { t: "2026-01-02T10:00:00.000Z", close: 25 }],
      previousClose: 19,
    }])));
  try {
    const r = await callApi("GET", `/api/live-prices?range=${range}`, { headers: (await bearer(scope, READ)).headers });
    assert.equal(r.status, 200);
    assertNoHoles(r.body);
    return r.body as Whole;
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
}

const eur = (amount: number) => ({ amount, currency: "EUR" });

const byHand = (accountId: string): Held => ({
  accountId, name: "By hand", value: 800, shares: 1, marketValue: 1000, marketValueSource: "manual", assetClass: "equity",
});
/** No listing and no market value: it counts at `value`, not at its cost basis. */
const unpriced = (accountId: string): Held => ({
  accountId, name: "Unlisted", value: 300, costBasis: 250, shares: 1, isin: isin(), assetClass: "equity",
});

test("EFFECTIVE VALUE IS THE LIVE PRICE WHERE THERE IS ONE, AND THE STORED VALUE WHERE THERE IS NOT", async () => {
  const { scope, accountId } = await user("ev");
  const id = isin();
  await scope.store.holdings.replace([accountId], [
    { accountId, name: "Fund", value: 500, shares: 4, isin: id, assetClass: "equity" },
    byHand(accountId), unpriced(accountId),
  ]);
  await syncSecurities(scope);
  await listed(scope, id);
  const b = await wholeOf(scope);
  assert.deepEqual(b.excluded.map((e) => e.name).toSorted(), ["By hand", "Unlisted"]);
  assert.deepEqual(b.market_value.value, eur(100));
  // 4 at 25, plus 1000 by hand, plus 300 unlisted. The previous is 4 at 19 plus the same 1300.
  assert.deepEqual(b.effective_value.value, eur(1400));
  assert.deepEqual(b.effective_previous_close.value, eur(1376));
  assert.deepEqual(b.effective_change.value, eur(24));
  assert.ok(Math.abs(b.effective_change_pct.value! - (24 / 1376) * 100) < 1e-9);
  assert.deepEqual(b.effective_points, [
    { at: "2026-01-02T09:00:00.000Z", effective_value: eur(1380) },
    { at: "2026-01-02T10:00:00.000Z", effective_value: eur(1400) },
  ]);
});

test("BEYOND A DAY, AN UNPRICED POSITION WITHHOLDS THE EFFECTIVE CHANGE AND ITS LINE, NOT THE VALUE", async () => {
  const { scope, accountId } = await user("ey");
  const id = isin();
  await scope.store.holdings.replace([accountId], [
    { accountId, name: "Fund", value: 500, shares: 4, isin: id, assetClass: "equity" },
    byHand(accountId),
  ]);
  await syncSecurities(scope);
  await listed(scope, id);
  const day = await wholeOf(scope, "DAY");
  const year = await wholeOf(scope, "YEAR");
  assert.deepEqual([day.effective_value.value, year.effective_value.value], [eur(1100), eur(1100)]);
  assert.deepEqual(day.effective_change.value, eur(24));
  assert.equal(day.effective_points.length, 2);
  for (const f of [year.effective_previous_close, year.effective_change, year.effective_change_pct]) {
    assert.equal(f.status, "WITHHELD");
    assert.match(f.reason!, /their value at the start of this range is not known/);
  }
  assert.deepEqual(year.effective_points, []);
});

test("WITH NOTHING PRICED LIVE, EFFECTIVE VALUE IS THE ALLOCATION'S EFFECTIVE TOTAL AND NOTHING HAS A CHANGE", async () => {
  const { scope, accountId } = await user("ew");
  await scope.store.holdings.replace([accountId], [byHand(accountId), unpriced(accountId)]);
  await syncSecurities(scope);
  const b = await wholeOf(scope);
  const allocation = await callApi("GET", "/api/allocation", { headers: (await bearer(scope, READ)).headers });
  assert.deepEqual(b.effective_value.value, (allocation.body as { effective_total: Money }).effective_total.value);
  assert.deepEqual(b.effective_value.value, eur(1300));
  for (const f of [b.effective_previous_close, b.effective_change, b.effective_change_pct]) {
    assert.equal(f.status, "WITHHELD");
    assert.match(f.reason!, /no position in the portfolio is priced live/);
  }
  assert.deepEqual(b.effective_points, []);
});

test("A PENSION'S FUNDS ARE LEFT OUT OF EFFECTIVE VALUE, AND STAY IN MARKET VALUE", async () => {
  const { scope, accountId } = await user("ex");
  const pension = await scope.store.accounts.create({
    sourceKey: `pension-${scope.userId}`, name: "Pension", institution: null, kind: "pension", currency: "EUR",
  });
  const [both, only] = [isin(), isin()];
  const fund = (account: string, id: string, shares: number): Held =>
    ({ accountId: account, name: "Fund", value: 500, shares, isin: id, assetClass: "equity" });
  await scope.store.holdings.replace([accountId, pension.id], [
    fund(accountId, both, 4), fund(pension.id, both, 6), fund(pension.id, only, 2), byHand(pension.id),
  ]);
  await syncSecurities(scope);
  await listed(scope, both);
  await listed(scope, only);
  const b = await wholeOf(scope);
  // Every account: 10 and 2 shares at 25. The depot's alone: 4 at 25.
  assert.deepEqual(b.market_value.value, eur(300));
  assert.deepEqual(b.items.map((i) => i.quantity).toSorted((x, y) => x - y), [2, 10]);
  assert.deepEqual(b.effective_value.value, eur(100));
  assert.deepEqual(b.effective_previous_close.value, eur(76));
  assert.deepEqual(b.effective_points.map((p) => p.effective_value.amount), [80, 100]);
});
