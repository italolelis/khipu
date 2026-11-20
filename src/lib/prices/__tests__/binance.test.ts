import assert from "node:assert/strict";
import { test } from "node:test";
import { candleFromKline, klineWindows, pickPair, QUOTE_PREFERENCE } from "../binance-pairs";

/* ---------------------------------------------------------------------------
   The arithmetic and the choosing, apart from the network.

   THE DANGEROUS PART OF A CRYPTO PRICE PROVIDER IS NOT THE FETCH. It is picking
   which pair to price against, and that decision is invisible once made: BTCEUR
   and BTCUSDT both return a plausible number for "the price of Bitcoin", and
   only one of them is a euro. The app already learned this with equities — the
   same ETF quotes in EUR on Xetra, in USD in London and sometimes in PENCE —
   and the rule it settled on is that a quote carries its currency. A crypto
   pair encodes the currency in the SYMBOL, so choosing the symbol IS choosing
   the currency, and a wrong choice reads as a 15% move.

   Tested against literal symbol lists rather than a live exchange, because the
   choosing is the part that has to be right and the network is the part that
   changes.
--------------------------------------------------------------------------- */

/** The shape `/api/v3/exchangeInfo` returns, reduced to what the picker reads. */
const sym = (symbol: string, base: string, quote: string, status = "TRADING") =>
  ({ symbol, baseAsset: base, quoteAsset: quote, status });

const BTC = [
  sym("BTCUSDT", "BTC", "USDT"),
  sym("BTCEUR", "BTC", "EUR"),
  sym("BTCGBP", "BTC", "GBP"),
  sym("BTCUSDC", "BTC", "USDC"),
];

test("THE REPORTING CURRENCY WINS, because the symbol IS the currency", () => {
  /* A euro portfolio priced against USDT is a currency bet nobody placed, and
     nothing on screen would say so — the number is simply 15% wrong in a way
     that looks like performance. Preferring the reporting currency also skips
     the FX conversion entirely, which is one fewer rate to be missing. */
  const p = pickPair(BTC, "BTC", "EUR");
  assert.equal(p?.symbol, "BTCEUR");
  assert.equal(p?.currency, "EUR");
});

test("a coin with no pair in the reporting currency falls back, and says which", () => {
  /* Most alt-coins have no euro pair at all. Refusing them would be worse than
     converting — but the fallback must be REPORTED as the currency it is, so
     the FX step upstream happens. Silence here is a dollar added to a euro. */
  const alt = [sym("SHIBUSDT", "SHIB", "USDT"), sym("SHIBUSDC", "SHIB", "USDC")];
  const p = pickPair(alt, "SHIB", "EUR");
  assert.equal(p?.symbol, "SHIBUSDT");
  assert.equal(p?.currency, "USDT");
});

test("the fallback order is fixed and stated, not whatever the list happened to contain", () => {
  /* `exchangeInfo` order is the exchange's business and can change without
     notice. Taking the first match would silently repoint a holding from USDT
     to GBP one morning, and every historical figure with it. */
  const shuffled = [...BTC].reverse();
  assert.equal(pickPair(shuffled, "BTC", "EUR")?.symbol, "BTCEUR");

  const noEur = BTC.filter((s) => s.quoteAsset !== "EUR");
  const first = QUOTE_PREFERENCE.find((q) => noEur.some((s) => s.quoteAsset === q));
  assert.equal(pickPair(noEur, "BTC", "EUR")?.currency, first);
});

test("A DELISTED PAIR IS NOT A PAIR, however well it matches", () => {
  // `status` is the exchange saying this no longer trades. Picking it yields a
  // symbol that resolves, stores, and then returns no candles for ever.
  const halted = [sym("BTCEUR", "BTC", "EUR", "BREAK"), sym("BTCUSDT", "BTC", "USDT")];
  assert.equal(pickPair(halted, "BTC", "EUR")?.symbol, "BTCUSDT");
});

test("a coin the exchange does not list is null, not a guess", () => {
  assert.equal(pickPair(BTC, "DOGE", "EUR"), null);
  assert.equal(pickPair([], "BTC", "EUR"), null);
});

test("the base asset must match exactly — no prefix matching", () => {
  /* "ETH" must not resolve against "ETHW" or "ETHFI". Symbol-level string
     matching is exactly how a holding comes to be priced as a different asset,
     and the research named it as the identity hazard crypto has and ISINs do
     not. */
  const near = [sym("ETHWEUR", "ETHW", "EUR"), sym("ETHFIUSDT", "ETHFI", "USDT")];
  assert.equal(pickPair(near, "ETH", "EUR"), null);
});

test("a kline row becomes a candle, in the order Binance documents", () => {
  /* The row is a positional array, which is a mistake waiting to happen: index
     1 is the OPEN and index 4 is the CLOSE, and both are plausible prices.
     Pinning it here means a misread shows up as a failing test rather than as a
     portfolio that is subtly wrong every day. */
  const row = [
    1_577_923_200_000, "6600.00", "6700.00", "6500.00", "6568.73", "12.5",
    1_578_009_599_999, "82109.13", 1234, "6.2", "40000.00", "0",
  ];
  const c = candleFromKline(row);
  assert.equal(c.date, "2020-01-02");
  assert.equal(c.close, 6568.73);
  // No adjusted close: a coin pays no dividend and does not split, so claiming
  // one would be inventing a distinction the asset does not have.
  assert.equal(c.adjClose, undefined);
});

test("a kline row that is not a number is rejected rather than becoming NaN", () => {
  assert.throws(() => candleFromKline([1_577_923_200_000, "x", "x", "x", "not-a-price"]));
  assert.throws(() => candleFromKline([]));
});

test("HISTORY IS PAGED, because one call caps at a thousand bars", () => {
  /* Measured: the endpoint returns at most 1000 rows whatever you ask for, and
     BTCEUR alone has more than that. A single call would silently return the
     most recent thousand days and the caller would never know the earlier ones
     existed. */
  const from = Date.parse("2020-01-01T00:00:00Z");
  const to = Date.parse("2026-08-02T00:00:00Z");
  const windows = klineWindows(from, to, 1000);

  assert.ok(windows.length > 2, `expected several pages, got ${windows.length}`);
  assert.equal(windows[0]!.start, from);
  // Contiguous and non-overlapping: a gap loses days, an overlap wastes calls.
  for (let i = 1; i < windows.length; i++) {
    assert.equal(windows[i]!.start, windows[i - 1]!.end + 86_400_000);
  }
  assert.ok(windows.at(-1)!.end >= to);
});

test("a window that fits in one page is one page", () => {
  const from = Date.parse("2026-07-01T00:00:00Z");
  const to = Date.parse("2026-08-01T00:00:00Z");
  assert.equal(klineWindows(from, to, 1000).length, 1);
});

test("a backwards range asks for nothing rather than looping", () => {
  const t = Date.parse("2026-08-01T00:00:00Z");
  assert.deepEqual(klineWindows(t, t - 86_400_000, 1000), []);
});
