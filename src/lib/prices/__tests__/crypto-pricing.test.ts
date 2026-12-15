import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { forgetFxQuote, forgetPrices, forgetSecurity } from "@/storage/__tests__/shared-reset";
import { scopeFor, globalScope, type Scope } from "@/lib/scope";
import {
  holdingSecurityIds, setSymbol, syncPrices, syncSecurities, trackedCurrencies,
} from "../sync";

/* ---------------------------------------------------------------------------
   A coin, from import to market value, through the pipeline every other
   holding uses.

   THE PROVIDER IS ALREADY BUILT AND ALREADY TESTED. `binance.test.ts` covers
   the part that chooses a pair and reads a bar. What is tested here is the
   WIRING, which is where this feature can go wrong without anything throwing:

     the coin routed to the securities provider, resolving nothing, so the
     position sits at cost for ever and reads as "waiting for tonight's sync";

     the coin priced against USDT and then dropped, because no FX rate exists
     for a stablecoin — a holding that has a price and still shows none;

     the holding looked up by ISIN, which a coin has not, so the closes land in
     the database and never reach the position.

   Every one of those is a plausible screen rather than an error, so each gets
   an assertion over the real database.

   THE EXCHANGE IS STUBBED, THE DATABASE IS NOT. Same split as the provider's
   own tests: the network is the part that changes and the decisions are the
   part that has to be right. What the stub cannot tell us — whether a coin
   really does have a Sunday close — is confirmed against the live exchange by
   `scripts/crypto-price-check.ts`, because a fixture that invents weekends
   would only ever prove the fixture.

   khipu-private#146 LEAVES THIS FILE IN `scripts/pg-pending.txt` STILL, BUT THE REASON HAS
   NARROWED. Every module it drives — `syncPrices`, `syncSecurities`,
   `trackedCurrencies`, `setSymbol`, `holdingSecurityIds` — goes through the
   port on both adapters, and as of this pass so does every FIXTURE write and
   read that has a per-user or per-instrument home: the account, the purchase
   transaction and the holding go through `scope.store`; a security's own
   fields and one user's overrides are read through `scope.shared` and
   `scope.store.securityOverrides`. The weekend-closes check that used to read
   `strftime('%w', date)` — SQLite dialect with no Postgres counterpart — now
   reads `scope.shared.prices.history()` and computes the day of week in
   TypeScript, which is the same computation on both adapters.

   WHAT IS LEFT IS ISOLATING THE THREE SHARED TABLES, AND THAT HAS NO PORT
   METHOD BY DESIGN. `securities`, `prices` and `fx_rates` carry no `user_id`,
   so a fresh random user id (below) is isolation enough for every OTHER
   table this file touches — but a coin's security row, its price series and
   the USD rate it converts through are the ONE THING here that is not
   per-user, and several tests need one cleared before they run so a sync
   resolves it from scratch instead of silently inheriting an earlier test's
   answer (or, since `securities` is shared across the whole suite, another
   file's — `coin:TEST` is also used by `importer.test.ts`). `src/domain/market.ts`
   and `src/domain/global.ts` argue why there is no delete on `Securities`,
   `Prices` or `Fx`: a method that exists only to let a test run twice is a
   method somebody eventually calls in anger, on a table every tenant shares.
   Adding one is a decision for whoever owns that port, not something this pass
   invents on its own authority — so the four `DELETE`s below are the one
   remaining reason `npm run test:pg` cannot run this file, and are commented
   at each site rather than smuggled in as ordinary setup.

   WHAT COVERS THE POSTGRES SIDE MEANWHILE: `value-holdings-rates.test.ts` drives
   `valueHoldings` through the shared store on both adapters, `crypto-import.test.ts`
   covers `syncSecurities` and the coin key on both, and `property-instalments.test.ts`
   covers `trackedCurrencies`. What is uncovered there is the ROUTING — which
   provider a coin is resolved by — and that is a decision in `routing.ts`, which
   touches no database at all.
--------------------------------------------------------------------------- */

/** The pairs the exchange lists, for every test in this file. */
const LISTED = [
  { symbol: "BTCEUR", baseAsset: "BTC", quoteAsset: "EUR", status: "TRADING" },
  { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING" },
  // No euro pair at all — the fallback case, and the one that needs converting.
  { symbol: "SHIBUSDT", baseAsset: "SHIB", quoteAsset: "USDT", status: "TRADING" },
  // A near-namesake, so "ETH" resolving would have to be a prefix match.
  { symbol: "ETHWEUR", baseAsset: "ETHW", quoteAsset: "EUR", status: "TRADING" },
];

/** When each pair's history starts. Asked for 2016, the exchange has less. */
const LISTED_FROM: Record<string, string> = { BTCEUR: "2020-01-01", SHIBUSDT: "2021-05-10" };
const CLOSE: Record<string, number> = { BTCEUR: 100_000, SHIBUSDT: 0.00002 };

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const TODAY = iso(Date.now());

/** One euro is this many dollars, every day. A round number, so the arithmetic
 *  in the assertion is legible rather than a second implementation of it. */
const USD_PER_EUR = 1.25;

const calls: string[] = [];
const realFetch = globalThis.fetch;

/** Daily bars for one page, in Binance's positional-array shape. */
function klines(url: URL): unknown[][] {
  const symbol = url.searchParams.get("symbol")!;
  const from = Math.max(
    Number(url.searchParams.get("startTime")),
    Date.parse(`${LISTED_FROM[symbol] ?? TODAY}T00:00:00Z`),
  );
  const to = Math.min(Number(url.searchParams.get("endTime")), Date.parse(TODAY));
  const close = CLOSE[symbol];
  if (close == null) return [];
  const out: unknown[][] = [];
  // EVERY CALENDAR DAY, weekends included — which is what the exchange does
  // and what nothing downstream may filter out.
  for (let t = from; t <= to; t += DAY) out.push([t, "0", "0", "0", String(close), "0"]);
  return out;
}

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push(href);
  const url = new URL(href);
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200, headers: { "content-type": "application/json" },
  });

  if (url.host === "api.binance.com") {
    if (url.pathname.endsWith("/exchangeInfo")) return json({ symbols: LISTED });
    if (url.pathname.endsWith("/klines")) return json(klines(url));
    if (url.pathname.endsWith("/ticker/price")) {
      const symbol = url.searchParams.get("symbol")!;
      return json({ symbol, price: String(CLOSE[symbol] ?? 0) });
    }
  }
  if (url.host === "api.frankfurter.dev") {
    const quote = url.searchParams.get("symbols");
    if (quote !== "USD") return json({ rates: {} });
    const rates: Record<string, Record<string, number>> = {};
    for (let t = Date.parse("2020-01-01"); t <= Date.parse(TODAY); t += DAY) {
      rates[iso(t)] = { USD: USD_PER_EUR };
    }
    return json({ rates });
  }
  // openFIGI and Yahoo. Answered rather than refused so an unrelated security
  // left in the test database by another file cannot fail this one — the
  // assertion below is about what was ASKED, not about what came back.
  return json(url.host === "api.openfigi.com" ? [] : {});
}) as typeof fetch;

after(() => { globalThis.fetch = realFetch; });

/**
 * A fresh user, a custody account and one purchase per coin — through the
 * port, on both adapters.
 *
 * A RANDOM ID RATHER THAN A COUNTER, deliberately — `store-parity.test.ts`'s
 * own convention. The database is rebuilt empty at the start of every run (on
 * either adapter, per `scripts/test-db.ts`), so a fresh UUID can never collide
 * with a row from an earlier run, and the three per-user tables this scope
 * writes then need no clearing of their own: there is nothing to clear.
 *
 * SECURITIES ARE GLOBAL AND STILL NEED CLEARING, and that is the one line here
 * that cannot become a `scope.store` call — see the header. Cleared before the
 * insert so a test that expects to resolve a coin from scratch is not silently
 * answered by whatever a previous test (or, since the table is shared across
 * the whole suite, a previous FILE) left behind.
 */
async function freshScope(coins: Array<{ coin: string; shares: number; cost: number }>) {
  const id = randomUUID();
  const scope = scopeFor(id);

  for (const c of coins) {
    await forgetSecurity(`coin:${c.coin}`);
  }

  await scope.store.users.ensure({ email: `cryptopx-${id}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "bunq crypto", kind: "custody", currency: "EUR", sourceKey: "bunq-crypto-custody",
  });

  // The shape `importCryptoTrades` leaves behind: a transaction carrying the
  // namespaced security, and a holding with no ISIN and no market value.
  for (const c of coins) {
    await scope.store.transactions.create({
      accountId: account.id, date: "2025-08-14", amount: -c.cost, currency: "EUR",
      description: `Purchase of ${c.coin}`, counterparty: c.coin,
      externalId: `bunq-crypto-${c.coin}`, securityId: `coin:${c.coin}`,
      quantity: c.shares, pricePerShare: c.cost / c.shares,
    });
  }
  await scope.store.holdings.replace([account.id], coins.map((c) => ({
    accountId: account.id, name: c.coin, isin: null,
    assetClass: "crypto", symbolHint: c.coin,
    value: c.cost, costBasis: c.cost, shares: c.shares, marketValue: null,
  })));

  return { scope, userId: id, accountId: account.id };
}

/** A coin's own row, read through the shared store rather than by hand. */
const security = (id: string) => globalScope().shared.securities.find(id);

/** One of this scope's holdings, by name — `holdings.list()` is a few rows. */
const holding = async (scope: Scope, name: string) =>
  (await scope.store.holdings.list()).find((h) => h.name === name);

test("A COIN IS PRICED BY THE CRYPTO PROVIDER, and the securities one is never asked", async () => {
  /* The routing failure is silent: Yahoo has no listing for "BTC" that it would
     admit to, so the coin resolves to nothing, keeps its cost basis, and reads
     on screen exactly like a position waiting for tonight's sync. */
  const { scope } = await freshScope([{ coin: "BTC", shares: 0.00456422, cost: 500 }]);
  const before = calls.length;

  await syncPrices(scope);

  const sec = await security("coin:BTC");
  assert.equal(sec?.symbol, "BTCEUR");
  assert.equal(sec?.provider, "binance", "the coin was resolved by the wrong provider");
  assert.equal(sec?.currency, "EUR");
  assert.ok(
    !calls.slice(before).some((u) => u.includes("yahoo") && /BTC/i.test(u)),
    "the securities provider was asked about a coin",
  );

  // THE MARKET VALUE FOLLOWS FROM THE SHARE COUNT AND THE CLOSE, with no
  // crypto-specific arithmetic anywhere: the same multiply every holding gets.
  const h = await holding(scope, "BTC");
  assert.equal(h?.marketValueSource, "provider");
  assert.equal(h?.marketValue, Math.round(0.00456422 * CLOSE.BTCEUR! * 100) / 100);
});

test("THE CLOSES REACH BACK AS FAR AS THE PAIR DOES, weekends and all", async () => {
  /* Asked for 2016 and the pair listed in 2020, so the series starts where the
     pair starts rather than where the request did. And a coin trades on a
     Sunday: nothing in this pipeline may quietly drop the day, or the value
     curve gains a hole every weekend and the returns are measured across it. */
  const { scope } = await freshScope([{ coin: "BTC", shares: 1, cost: 1 }]);
  /* `prices` IS GLOBAL AND HAS NO DELETE ON THE PORT — see the header. Cleared
     by hand so this test measures a sync starting from nothing, rather than
     the span an earlier test (or file) already wrote for the same symbol. */
  await forgetPrices("BTCEUR");

  await syncPrices(scope);

  // THROUGH THE PORT, NOT `strftime`. `history()` returns the whole series,
  // oldest first, on both adapters — the day-of-week check that used to be
  // SQLite-dialect SQL is now the same TypeScript on either one.
  const series = await scope.shared.prices.history("BTCEUR");
  assert.equal(series[0]?.date, LISTED_FROM.BTCEUR);
  assert.equal(series.at(-1)?.date, TODAY);
  // Every calendar day between the two, so no day was filtered on its way in.
  const days = (Date.parse(TODAY) - Date.parse(LISTED_FROM.BTCEUR)) / DAY + 1;
  assert.equal(series.length, days, "the stored series is missing days the exchange sent");

  const weekend = series.filter((p) => {
    const dow = new Date(`${p.date}T00:00:00Z`).getUTCDay();
    return dow === 0 || dow === 6;
  }).length;
  assert.ok(weekend > 0, "every weekend close was dropped on the way into the database");
});

test("A COIN WITH NO EURO PAIR IS CONVERTED, not added at par and not dropped", async () => {
  /* Both failures here look the same from the code and neither throws. Added at
     par, a dollar becomes a euro and the position is overstated by the whole FX
     move. Dropped, the coin has a perfectly good price and still shows none,
     which reads as a provider that does not cover it. */
  const { scope } = await freshScope([{ coin: "SHIB", shares: 5_000_000, cost: 100 }]);
  /* THE RATE MUST BE FETCHED BY THIS RUN, not found lying about. `fx_rates` is
     global and has no delete on the port — see the header — and this database
     is rebuilt only once for the whole run, so leaving another test's USD rows
     in place made this pass with the currency the sync asks Frankfurter for
     left wrong — the coin quotes in USDT, and nothing publishes a USDT rate. */
  await forgetFxQuote("USD");

  const r = await syncPrices(scope);

  const sec = await security("coin:SHIB");
  assert.equal(sec?.symbol, "SHIBUSDT");
  assert.equal(sec?.currency, "USDT", "the quote's own currency did not travel with it");

  const h = await holding(scope, "SHIB");
  const gross = 5_000_000 * CLOSE.SHIBUSDT!;
  assert.equal(h?.marketValue, Math.round((gross / USD_PER_EUR) * 100) / 100,
    "a stablecoin quote was added to a euro total at par, or was not converted at all");
  assert.deepEqual(r.warnings, [], "the coin was priced and then discarded for want of a rate");
});

test("THE REFRESH THAT PRICES EVERYTHING ELSE CAN SEE A COIN", async () => {
  /* No separate schedule and no second trigger — the automatic refresh decides
     it is due by asking how old the newest close for anything HELD is, and it
     gathered holdings by ISIN. A portfolio of nothing but coins therefore
     looked like a portfolio of nothing, which is the "no prices" branch: a full
     backfill started on every page load until the cooldown swallowed it. */
  const { scope } = await freshScope([{ coin: "BTC", shares: 1, cost: 1 }]);
  assert.deepEqual([...await holdingSecurityIds(scope)], ["coin:BTC"]);
});

test("A COIN SOLD IN FULL DOES NOT FORGET THAT IT IS A COIN", async () => {
  /* Securities are reached from two directions and only one carries a class.
     Sell a coin outright and its holding row goes, so the next sync rebuilds
     the security from the TRADE HISTORY alone — which knows the id and the name
     and nothing else. Writing that null over "crypto" costs the routing: the
     coin goes back into the pending queue at the securities provider, under the
     symbol the crypto one gave it. */
  const { scope, accountId } = await freshScope([{ coin: "BTC", shares: 1, cost: 1 }]);
  await syncSecurities(scope);
  // Every holding in this scope's own custody account, replaced with none —
  // `holdings.replace` with an empty list is exactly the per-user delete this
  // used to spell as raw SQL, and it is scoped by the port rather than by hand.
  await scope.store.holdings.replace([accountId], []);

  await syncSecurities(scope);

  assert.equal((await security("coin:BTC"))?.assetClass, "crypto");
});

test("A COIN'S PAIR IS NOT REPORTED AS A LISTING THE READER CHOSE", async () => {
  /* A broker's ticker encodes an exchange, so it is evidence about one person's
     listing and gets pinned as their override. A coin's ticker encodes nothing
     — BTC is BTC for everyone — and pinning it files a correction against a row
     nobody has touched, which the settings table then labels as set by hand. */
  const { scope } = await freshScope([{ coin: "BTC", shares: 1, cost: 1 }]);

  await syncPrices(scope);

  const overrides = await scope.store.securityOverrides.list();
  assert.equal(overrides.length, 0, "a correction the reader never made was recorded for them");
});

test("A COIN'S PAIR CAN BE CORRECTED BY HAND, at the exchange that has it", async () => {
  /* Resolve-once-and-allow-a-correction is only true if the correction can be
     entered. Every correction was verified at the DEFAULT provider, where
     BTCUSDT is not a symbol at all — so the refusal named the ticker rather
     than the mismatch, and a coin could never be repointed. */
  const { scope } = await freshScope([{ coin: "BTC", shares: 1, cost: 1 }]);
  await syncPrices(scope);

  const r = await setSymbol(scope, "coin:BTC", "BTCUSDT");

  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /USDT/);
});

test("A RATE IS FETCHED FOR WHAT A STABLECOIN QUOTE CONVERTS THROUGH", async () => {
  /* The list of currencies to fetch a rate for had its own copy of the alias,
     so it knew pence and not USDT — and nothing publishes a USDT rate, so
     asking for one gets nothing and the coin stays unconvertible for ever with
     no way to clear the flag. Asserted here rather than through a sync, because
     `fx_rates` is global and a USD rate another row already needed would make
     the wrong version of this pass. */
  await forgetSecurity("coin:TEST");
  const g = globalScope();
  await g.shared.securities.upsert({
    id: "coin:TEST", isin: null, name: "TEST", assetClass: "crypto",
  });
  // `upsert` never takes a currency — see `src/domain/market.ts` — because
  // setting one without a symbol is exactly the half-resolved state a real
  // import cannot produce. `resolve` is the port's own way to write both
  // together, so the fixture goes through it rather than around it.
  await g.shared.securities.resolve("coin:TEST", {
    symbol: "TESTUSDT", currency: "USDT", exchange: null,
    provider: "binance", resolvedAt: "2020-01-01",
  });

  /* A READER WHO HOLDS IT: the list is this reader's currencies, not every
     reader's (F-3613014123), so the coin has to be one of theirs. */
  const { scope } = await freshScope([]);
  await scope.store.securityLabels.record({ securityId: "coin:TEST", name: "TEST", assetClass: "crypto" });
  const tracked = await trackedCurrencies(scope);

  assert.ok(tracked.has("USD"), "no rate would ever be fetched for a USDT-quoted coin");
  assert.ok(!tracked.has("USDT"), "a rate was sought for a currency nobody publishes");
  await forgetSecurity("coin:TEST");
});

test("A COIN THE EXCHANGE DOES NOT LIST SAYS SO, and stays at cost", async () => {
  /* The one honest answer. A stale or invented price for an uncovered coin is
     the failure this whole app is written against, and "no listing" is a fact
     the screen can show. */
  const { scope } = await freshScope([{ coin: "ETH", shares: 2, cost: 4000 }]);

  await syncPrices(scope);

  const sec = await security("coin:ETH");
  assert.equal(sec?.symbol, null, "a coin was resolved against a pair that is not its own");
  assert.match(sec?.resolveError ?? "", /no listing/i);
  assert.equal((await holding(scope, "ETH"))?.marketValue, null,
    "an uncovered coin claimed a market value");
});
