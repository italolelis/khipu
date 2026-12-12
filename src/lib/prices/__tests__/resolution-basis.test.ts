import assert from "node:assert/strict";
import { after, test } from "node:test";
import { yahooProvider } from "../yahoo";
import { binanceProvider } from "../binance";

/* ---------------------------------------------------------------------------
   A provider says when only the caller's own text found the listing: the
   free-text name, or a ticker hint nothing checked against the identifier.

   The price sync keeps such an answer off the shared row every reader is
   valued on, because the name is what ONE reader's import called the
   instrument (X-a464344600). From outside the provider, an ISIN search that
   found nothing and fell back to the name looks exactly like one that found the
   listing, so the provider is the only place this can be decided.

   The network is stubbed: a search answers only the query it is given, and
   every chart has one close.
--------------------------------------------------------------------------- */

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

/** Yahoo's search answers by query; every symbol charts in euros. */
function yahooAnswers(byQuery: Record<string, string[]>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.pathname.includes("/search")) {
      return json({ quotes: (byQuery[url.searchParams.get("q") ?? ""] ?? []).map((symbol) => ({ symbol })) });
    }
    return json({ chart: { result: [{
      meta: { currency: "EUR", regularMarketPrice: 10, exchangeName: "GER" },
      timestamp: [1_700_000_000], indicators: { quote: [{ close: [10] }] },
    }] } });
  }) as typeof fetch;
}

test("YAHOO: A LISTING FOUND ONLY BY THE NAME SAYS SO", async () => {
  yahooAnswers({ "Something a reader typed": ["NAMED.DE"] });
  const r = await yahooProvider.resolve({ isin: "XX0000000001", name: "Something a reader typed" });
  assert.equal(r?.symbol, "NAMED.DE");
  assert.equal(r?.matchedOn, "name", "a name-search answer was reported as an identifier match");
});

test("YAHOO: A LISTING THE ISIN FOUND DOES NOT", async () => {
  yahooAnswers({ XX0000000002: ["ISIN.DE"], "Some fund": ["NAMED.DE"] });
  const byIsin = await yahooProvider.resolve({ isin: "XX0000000002", name: "Some fund" });
  assert.equal(byIsin?.symbol, "ISIN.DE");
  assert.equal(byIsin?.matchedOn, undefined);

  /* An identifier service's listing for the ISIN is the identifier's evidence. */
  const byListing = await yahooProvider.resolve({ isin: "XX0000000009", name: "Some fund", listings: ["FIGI.DE"] });
  assert.equal(byListing?.symbol, "FIGI.DE");
  assert.equal(byListing?.matchedOn, undefined);
});

test("YAHOO: A LISTING ONLY THE CALLER'S HINT FOUND SAYS SO", async () => {
  /* The hint is the reader's own import text (a broker ticker read from a file
     they uploaded), and nothing checks it against the ISIN. */
  yahooAnswers({ XX0000000003: ["ISIN.DE"] });
  const byHint = await yahooProvider.resolve({ isin: "XX0000000003", name: "Some fund", hints: ["HINT.DE"] });
  assert.equal(byHint?.symbol, "HINT.DE", "precondition: the hint ranks first");
  assert.equal(byHint?.matchedOn, "hint", "a hint nothing corroborated was reported as an identifier match");

  const noIsin = await yahooProvider.resolve({ name: "Some fund", hints: ["HINT.DE"] });
  assert.equal(noIsin?.matchedOn, "hint");

  /* A hint the ISIN search also returned is corroborated. */
  yahooAnswers({ XX0000000004: ["HINT.DE", "OTHER.L"] });
  const corroborated = await yahooProvider.resolve({ isin: "XX0000000004", name: "Some fund", hints: ["HINT.DE"] });
  assert.equal(corroborated?.symbol, "HINT.DE");
  assert.equal(corroborated?.matchedOn, undefined);
});

test("BINANCE: A PAIR SAYS WHETHER THE NAME OR THE TICKER HINT FOUND IT", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ symbols: [
    { symbol: "ABCEUR", baseAsset: "ABC", quoteAsset: "EUR", status: "TRADING" },
  ] }), { status: 200 })) as typeof fetch;

  const byName = await binanceProvider.resolve({ name: "ABC" });
  assert.equal(byName?.symbol, "ABCEUR");
  assert.equal(byName?.matchedOn, "name");

  /* The only input the exchange reads is the caller's text, either way. */
  const byHint = await binanceProvider.resolve({ name: "Anything", hints: ["ABC"] });
  assert.equal(byHint?.symbol, "ABCEUR");
  assert.equal(byHint?.matchedOn, "hint");
});
