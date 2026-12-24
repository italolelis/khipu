import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, mock, test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { yahooProvider } from "@/lib/prices/yahoo";
import { binanceProvider } from "@/lib/prices/binance";
import type { PriceProvider } from "@/lib/prices/types";
import { resolveSymbols, setSymbol, symbolsFor, syncPrices, syncSecurities } from "@/lib/prices/sync";
import { getLivePrices, liveFeed } from "@/services/prices";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   Another reader's first filing never locks this reader out of their own price.

   ADR-0041 keeps the shared row's first class, and that class routes the first
   resolution. It argued the window "closes at the first success" because a
   stock ISIN filed as a coin finds no pair. It does find one: the crypto
   provider matches whatever coin shares the name's first letters, the success
   pins `provider: binance` on the row every reader shares, and from then on
   `setSymbol` verified every reader's correction at the exchange, so a correct
   stock ticker was refused (F-2085e9813c).

   A second shape rides the same shared row: when the ISIN search finds
   nothing, resolution searches by the syncing reader's own NAME, and that
   answer was written to the row everybody is valued on (X-a464344600).

   THE PROVIDERS ARE STUBBED, THE DATABASE IS NOT. The registry hands out these
   two objects by reference, so replacing their methods here is what every
   `getProvider` call sees. The network (openFIGI) is refused, so nothing a
   real provider says can decide an assertion.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
/** Twelve characters, two letters first: the shape the sync reads as an ISIN. */
const isinFor = (n: number) => `XT${tag}${String(n).padStart(2, "0")}`;

const COIN_PAIR = `CN${tag}EUR`;
const STOCK = `ST${tag}.DE`;
const NAMED = `NM${tag}.DE`;
const STOCK_CLOSE = 50;
const TODAY = new Date().toISOString().slice(0, 10);

type Stub = Pick<PriceProvider, "resolve" | "quote" | "history" | "splits">;
const real = new Map<PriceProvider, Stub>(
  [yahooProvider, binanceProvider].map((p) => [p, {
    resolve: p.resolve, quote: p.quote, history: p.history, splits: p.splits,
  }]),
);
function stub(p: PriceProvider, s: Partial<Stub>) { Object.assign(p, s); }

/** What the Yahoo stub answers resolution with, per test. */
let yahooAnswer: { symbol: string; matchedOn?: "name" | "hint" } | null = null;
const resolvedAt = { yahoo: 0, binance: 0 };

const realFetch = globalThis.fetch;
beforeEach(() => {
  resolvedAt.yahoo = 0; resolvedAt.binance = 0;
  globalThis.fetch = (async () => new Response("offline", { status: 503 })) as typeof fetch;
  /* The exchange matches ANY name to a pair: the wrong-coin success the ADR
     said could not happen. */
  stub(binanceProvider, {
    resolve: async () => { resolvedAt.binance++; return { symbol: COIN_PAIR, currency: "EUR", exchange: "Binance" }; },
    quote: async (s) => s === COIN_PAIR ? { symbol: s, price: 7, currency: "EUR", asOf: TODAY } : null,
    history: async (s) => s === COIN_PAIR ? [{ date: TODAY, close: 7 }] : [],
  });
  stub(yahooProvider, {
    resolve: async () => {
      resolvedAt.yahoo++;
      return yahooAnswer ? { currency: "EUR", exchange: "XETRA", ...yahooAnswer } : null;
    },
    quote: async (s) => s === STOCK || s === NAMED
      ? { symbol: s, price: STOCK_CLOSE, currency: "EUR", asOf: TODAY } : null,
    history: async (s) => s === STOCK || s === NAMED ? [{ date: TODAY, close: STOCK_CLOSE }] : [],
    splits: async () => [],
  });
});
after(() => {
  globalThis.fetch = realFetch;
  for (const [p, s] of real) Object.assign(p, s);
});

/** A reader holding ten shares of one ISIN, imported under their own name and class. */
async function reader(holding: { isin: string; name: string; assetClass: string; symbolHint?: string }) {
  const id = randomUUID();
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `reader-route-${id}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Depot", institution: "test", kind: "brokerage", currency: "EUR",
  });
  await scope.store.holdings.replace([account.id], [{
    accountId: account.id, name: holding.name, isin: holding.isin,
    assetClass: holding.assetClass, symbolHint: holding.symbolHint,
    value: 100, shares: 10, costBasis: 100,
  }]);
  return scope;
}

const heldValue = async (scope: ReturnType<typeof scopeFor>, isin: string) =>
  (await scope.store.holdings.list()).find((h) => h.isin === isin)?.marketValue ?? null;

/** A files the ISIN first, as a coin, and it resolves at the exchange. */
async function filedAsCoinFirst(isin: string) {
  const a = await reader({ isin, name: "Coin", assetClass: "crypto" });
  await syncSecurities(a);
  await resolveSymbols(a);
  const shared = await globalScope().shared.securities.find(isin);
  assert.equal(shared?.provider, "binance", "precondition: A's first filing pinned the exchange");
  assert.equal(shared?.symbol, COIN_PAIR);
  return a;
}

test("A READER WHOSE CLASS DISAGREES CAN SET A STOCK TICKER, AND IS VALUED ON IT", async () => {
  const isin = isinFor(1);
  const a = await filedAsCoinFirst(isin);
  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });
  await syncSecurities(b);

  const set = await setSymbol(b, isin, STOCK);
  assert.equal(set.ok, true, `B's correction was verified at the exchange A's filing chose: ${set.message}`);

  await syncPrices(b);
  assert.equal((await symbolsFor(b)).get(isin), STOCK, "B's own correction did not survive B's next sync");
  assert.equal(await heldValue(b, isin), 10 * STOCK_CLOSE, "B's position was not valued on B's own ticker");

  /* And A, whose class routes the shared row, is untouched by B's correction. */
  assert.equal((await globalScope().shared.securities.find(isin))?.symbol, COIN_PAIR);
  assert.equal((await symbolsFor(a)).get(isin), undefined, "B's correction reached A");
});

test("A READER WHOSE CLASS DISAGREES IS RESOLVED AT THEIR OWN PROVIDER, NOT ON THE OTHER READER'S PAIR", async () => {
  /* Without touching anything by hand. The shared row is resolved, at the
     exchange; B's class routes to the securities provider, so B's sync asks
     it, keeps the answer as B's own, and leaves the shared row as A left it. */
  yahooAnswer = { symbol: STOCK };   // found by the ISIN, not the name
  const isin = isinFor(2);
  await filedAsCoinFirst(isin);
  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });

  await syncPrices(b);
  assert.equal((await symbolsFor(b)).get(isin), STOCK, "B was left on the pair another reader's filing chose");
  assert.equal(await heldValue(b, isin), 10 * STOCK_CLOSE, "B was valued as a coin");
  const shared = await globalScope().shared.securities.find(isin);
  assert.equal(shared?.symbol, COIN_PAIR, "B's own route rewrote the row A is priced on");
  assert.equal(shared?.provider, "binance");
});

test("A RESOLUTION FOUND BY ONE READER'S OWN NAME STAYS THAT READER'S", async () => {
  /* No ISIN candidate and no hint: the provider searched by the name A's
     import gave, which is A's free text. It is A's pinned listing and nobody
     else's, and the shared row stays unresolved for B to resolve on B's own. */
  yahooAnswer = { symbol: NAMED, matchedOn: "name" };
  const isin = isinFor(3);
  const a = await reader({ isin, name: "Something A typed", assetClass: "etf" });
  await syncSecurities(a);
  await resolveSymbols(a);

  assert.equal((await symbolsFor(a)).get(isin), NAMED, "A's own name search did not become A's listing");
  const shared = await globalScope().shared.securities.find(isin);
  assert.equal(shared?.symbol ?? null, null, "one reader's name search was written to the row every reader is valued on");

  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });
  yahooAnswer = null;   // B's own resolution finds nothing
  await syncPrices(b);
  assert.equal((await symbolsFor(b)).get(isin), undefined, "A's name search reached B as an override");
  assert.equal(await heldValue(b, isin), null, "B was valued on the listing A's name found");
});

test("A RESOLUTION BY IDENTIFIER STILL RESOLVES THE SHARED ROW FOR EVERYBODY", async () => {
  /* The ordinary case is unchanged: an ISIN match is knowledge every holder
     benefits from, resolved once. */
  yahooAnswer = { symbol: STOCK };   // found by the ISIN, not the name
  const isin = isinFor(4);
  const a = await reader({ isin, name: "World ETF", assetClass: "etf" });
  await syncSecurities(a);
  await resolveSymbols(a);

  const shared = await globalScope().shared.securities.find(isin);
  assert.equal(shared?.symbol, STOCK);
  assert.equal((await symbolsFor(a)).get(isin), undefined, "an identifier match was pinned as a hand correction");

  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });
  const before = resolvedAt.yahoo;
  await syncPrices(b);
  assert.equal(resolvedAt.yahoo, before, "a reader who agrees with the shared row resolved it again");
  assert.equal(await heldValue(b, isin), 10 * STOCK_CLOSE);
});

test("A READER WITH NO CLASS OF THEIR OWN CAN STILL SET AND KEEP A STOCK TICKER", async () => {
  /* B's import named no class (a holding with no `assetClass`, or a trade
     alone), so B has no route of their own to verify at. The shared row's route
     is A's filing, the exchange: a correct stock ticker must still be settable,
     verified at the provider that knows it, and priced there afterwards. */
  const isin = isinFor(5);
  const a = await filedAsCoinFirst(isin);
  const b = await reader({ isin, name: "World ETF", assetClass: "" });
  await syncSecurities(b);

  const set = await setSymbol(b, isin, STOCK);
  assert.equal(set.ok, true, `a classless reader's correction was verified only at the exchange: ${set.message}`);

  await syncPrices(b);
  assert.equal((await symbolsFor(b)).get(isin), STOCK, "B's own correction did not survive B's next sync");
  assert.equal(await heldValue(b, isin), 10 * STOCK_CLOSE, "B's ticker was fetched at the exchange, not where it verified");
  assert.equal((await globalScope().shared.securities.find(isin))?.symbol, COIN_PAIR);
  assert.equal((await symbolsFor(a)).get(isin), undefined, "B's correction reached A");
});

test("TODAY'S SESSION PRICES A READER'S OWN TICKER WHERE IT VERIFIED, NOT ON THE SHARED ROW'S ROUTE", async () => {
  /* The live view is the securities provider's feed, and it used to pick its
     symbols by the SHARED row's route: B's stock ticker, set over a row A filed
     as a coin, was dropped as a coin, and A's coin pair would have been asked
     of a feed that has never heard of it had the routes been the other way. */
  const isin = isinFor(6);
  const a = await filedAsCoinFirst(isin);
  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });
  await syncSecurities(b);
  assert.equal((await setSymbol(b, isin, STOCK)).ok, true);

  const asked: string[] = [];
  const quoteCurrency = mock.method(liveFeed, "quoteCurrency", async (s: string) => { asked.push(s); return "EUR"; });
  const fetchSpark = mock.method(liveFeed, "fetchSpark", async () => ({}));
  try {
    await getLivePrices(sessionContext(b), { range: "day" });
    assert.deepEqual(asked, [STOCK], "B's own stock ticker was left out of the live view as a coin");

    asked.length = 0;
    await getLivePrices(sessionContext(a), { range: "day" });
    assert.deepEqual(asked, [], "A's coin pair was asked of the securities feed");
  } finally {
    quoteCurrency.mock.restore();
    fetchSpark.mock.restore();
  }
});

test("A RESOLUTION ONLY ONE READER'S OWN TICKER HINT PRODUCED STAYS THAT READER'S", async () => {
  /* The hint is read from the file A uploaded, so it is A's text just as A's
     name is, and the provider takes it without checking it against the ISIN.
     Written to the shared row it would decide B's listing too. */
  yahooAnswer = { symbol: NAMED, matchedOn: "hint" };
  const isin = isinFor(7);
  const a = await reader({ isin, name: "World ETF", assetClass: "etf", symbolHint: NAMED });
  await syncSecurities(a);
  await resolveSymbols(a);

  assert.equal((await symbolsFor(a)).get(isin), NAMED, "A's own hint did not become A's listing");
  const shared = await globalScope().shared.securities.find(isin);
  assert.equal(shared?.symbol ?? null, null, "one reader's hint was written to the row every reader is valued on");

  const b = await reader({ isin, name: "World ETF", assetClass: "etf" });
  yahooAnswer = null;
  await syncPrices(b);
  assert.equal((await symbolsFor(b)).get(isin), undefined, "A's hint reached B as an override");
  assert.equal(await heldValue(b, isin), null, "B was valued on the listing A's hint chose");
});
