import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLots } from "@/lib/lots";
import { securityKeyFor } from "@/lib/prices/sync";
import { mapBinance, type BinanceFxRate, type BinanceMapInput } from "../map";

/* ---------------------------------------------------------------------------
   Invented Binance API literals at the mapper seam.

   Every assertion pins an accounting choice whose failure would still look
   like a valid balance: signed fills, price evidence, lot closure, fee units,
   or the gap between what Binance says is held and what history explains.
--------------------------------------------------------------------------- */

const date = "2026-01-03";
const time = Date.parse(`${date}T00:00:00Z`);
const input = (over: Partial<BinanceMapInput> = {}): BinanceMapInput => ({
  balances: [], trades: [], prices: { BTC: 120 }, closes: {}, fx: {}, reportingCurrency: "EUR", asOf: date, ...over,
});
const trade = (over: Partial<BinanceMapInput["trades"][number]> = {}) => ({
  id: 1, symbol: "BTCEUR", baseAsset: "BTC", quoteAsset: "EUR", qty: "0.1", quoteQty: "10", isBuyer: true,
  commission: "0", commissionAsset: "EUR", time, ...over,
});
const usdEur = { from: "USD", to: "EUR", rate: 0.92 } as const;

test("fiat fills preserve signed sells and account for fees in the quote currency", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.05" }],
    trades: [trade({ qty: "0.1", quoteQty: "10", commission: "0.5", commissionAsset: "EUR" }),
      trade({ id: 2, qty: "0.05", isBuyer: false, quoteQty: "5", commission: "0", commissionAsset: "EUR" })],
  }));
  assert.deepEqual(r.transactions.map((t) => [t.quantity, t.amount]), [[0.1, -10.5], [-0.05, 5]]);
  assert.equal(r.holdings[0]?.costBasis, 5.25);

  const sell = mapBinance(input({ trades: [trade({ id: 3, isBuyer: false, qty: "0.05", quoteQty: "5", commission: "0.01", commissionAsset: "EUR" })] }));
  assert.equal(sell.transactions[0]!.amount, 4.99);
  assert.equal(sell.transactions[0]!.pricePerShare, 100, "the execution price stays gross of fees");
});

test("stablecoin quote trades dispose the stablecoin and acquire the coin in USD-converted value", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.1" }, { asset: "USDT", free: "0" }],
    trades: [trade({ id: 9, symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "100", commissionAsset: "USDT", commission: "2" })],
    fx: { [date]: usdEur },
  }));
  assert.equal(r.transactions.length, 2);
  const btc = r.transactions.find((t) => t.securityIsin === "coin:BTC")!;
  const stable = r.transactions.find((t) => t.securityIsin === "coin:USDT" && !t.description.startsWith("FEE"))!;
  assert.deepEqual([btc.quantity, btc.amount, btc.currency], [0.1, -93.84, "EUR"]);
  assert.deepEqual([stable.quantity, stable.amount, stable.currency], [-102, 93.84, "EUR"]);
  assert.ok(r.accounts.every((a) => a.externalId !== "binance-EUR" || a.balance === 0));
  assert.ok(r.transactions.every((t) => t.accountExternalId === "binance-EUR"));
  const lots = buildLots([{ date, amount: -92, quantity: 100 }, { date: "2026-01-04", amount: 92, quantity: -100 }]);
  assert.ok(Math.abs(lots.disposals[0]!.proceeds - lots.disposals[0]!.cost) < 1e-8);
  assert.equal(stable.quantity, -102);
});

test("stablecoin disposal realises approximately zero when the recorded USD cost is unchanged", () => {
  const r = mapBinance(input({
    balances: [{ asset: "USDT", free: "0" }, { asset: "BTC", free: "0.1" }],
    trades: [
      trade({ id: 1, symbol: "USDTEUR", baseAsset: "USDT", quoteAsset: "EUR", qty: "102", quoteQty: "93.84", time: time - 1 }),
      trade({ id: 2, symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", qty: "0.1", quoteQty: "100", commissionAsset: "USDT", commission: "2", time }),
    ], fx: { [date]: usdEur },
  }));
  const stableRows = r.transactions.filter((t) => t.securityIsin === "coin:USDT");
  const lots = buildLots(stableRows.map((t) => ({ date: t.date, quantity: t.quantity!, amount: t.amount })));
  assert.ok(Math.abs(lots.disposals[0]!.proceeds - lots.disposals[0]!.cost) < 1e-8, "quote fee is folded into the stablecoin lot, not separately disposed");
});

test("missing or wrongly named USD FX refuses stablecoin legs instead of assuming par", () => {
  const r = mapBinance(input({
    trades: [trade({ symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "100" })],
    fx: { [date]: { from: "GBP", to: "EUR", rate: 1.2 } as unknown as BinanceFxRate },
  }));
  assert.equal(r.transactions.length, 0);
  assert.match(r.warnings.join(" "), /USD.*EUR.*FX/i);
});

test("stablecoin FX uses the latest prior rate within four days, and USD reports at par", () => {
  const saturday = Date.parse("2026-01-10T12:00:00Z");
  const priorDay = "2026-01-09";
  const prior = mapBinance(input({ trades: [trade({ symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "10", time: saturday })], fx: { [priorDay]: usdEur } }));
  assert.ok(Math.abs(prior.transactions[0]!.amount + 9.2) < 1e-10);
  const usd = mapBinance(input({ reportingCurrency: "USD", trades: [trade({ symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "10" })] }));
  assert.equal(usd.transactions[0]!.amount, -10);
});

test("Convert history is costed as a fiat, stablecoin, or coin swap", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.1" }, { asset: "USDC", free: "0" }],
    convert: [
      { id: "usd", fromAsset: "USDC", toAsset: "BTC", fromAmount: "100", toAmount: "0.1", time },
      { id: "fiat", fromAsset: "EUR", toAsset: "ETH", fromAmount: "50", toAmount: "0.02", time: time + 1 },
      { id: "swap", fromAsset: "BTC", toAsset: "ETH", fromAmount: "0.01", toAmount: "0.2", time: time + 2 },
    ],
    fx: { [date]: usdEur },
  }));
  assert.deepEqual(r.transactions.map((t) => t.externalId), ["convert-usd-coin", "convert-usd-coin-stable", "convert-fiat-coin"]);
  assert.deepEqual(r.transactions.slice(0, 2).map((t) => t.amount), [-92, 92]);
  assert.match(r.warnings.join(" "), /1 coin-for-coin swap was not imported/);
});

test("card purchases are both an internal fiat deposit and a coin acquisition", () => {
  const r = mapBinance(input({ fiat: [{ id: "card-1", asset: "EUR", amount: "100", cryptoAsset: "BTC", cryptoAmount: "0.001", time, kind: "card" }] }));
  assert.equal(r.transactions.length, 2);
  assert.equal(r.transactions[0]!.isInternal, true);
  assert.equal(r.transactions[0]!.amount, 100);
  assert.equal(r.transactions[1]!.amount, -100);
  assert.equal(r.transactions[1]!.quantity, 0.001);
  assert.equal(r.transactions[1]!.externalId, "fiat-card-1-trade");
});

test("Cash Balance card buys do not invent a second EUR deposit", () => {
  const r = mapBinance(input({ balances: [{ asset: "EUR", free: "0" }],
    fiat: [{ id: "deposit", asset: "EUR", amount: "100", time: time - 1, kind: "deposit" },
      { id: "cash-card", asset: "EUR", amount: "100", cryptoAsset: "BTC", cryptoAmount: "0.001",
        time, kind: "card", paymentMethod: "Cash Balance" }] }));
  const eur = r.transactions.filter((t) => t.currency === "EUR").reduce((sum, t) => sum + t.amount, 0);
  assert.equal(eur, r.accounts.find((a) => a.currency === "EUR")!.balance);
  assert.equal(r.transactions.filter((t) => t.externalId === "fiat-cash-card").length, 0);
});

test("all source rows are stable-sorted by time before building FIFO lots", () => {
  const r = mapBinance(input({ balances: [{ asset: "BTC", free: "0" }],
    trades: [trade({ id: 2, isBuyer: false, qty: "0.001", quoteQty: "100", time: time + 2 })],
    fiat: [{ id: "card", asset: "EUR", amount: "100", cryptoAsset: "BTC", cryptoAmount: "0.001", time: time + 1, kind: "card" }] }));
  assert.deepEqual(r.transactions.map((t) => t.description), ["Binance card funding", "BUY BTC with Binance card", "SELL BTC via EUR"]);
  assert.doesNotMatch(r.warnings.join(" "), /no crypto asset|refus/i);
});

test("third-asset commissions dispose that asset, and quote commissions reduce stablecoin units", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BNB", free: "0.09" }, { asset: "BTC", free: "0.1" }],
    trades: [trade({ id: 1, baseAsset: "BNB", quoteAsset: "EUR", symbol: "BNBEUR", qty: "0.1", quoteQty: "10" }),
      trade({ id: 2, symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "100", commissionAsset: "BNB", commission: "0.01" })],
    fx: { [date]: usdEur },
  }));
  assert.equal(r.holdings.find((h) => h.name === "BNB")?.shares, 0.09);
  assert.ok(Math.abs(r.holdings.find((h) => h.name === "BNB")!.costBasis! - 9) < 1e-8);
  assert.ok(r.transactions.some((t) => t.securityIsin === "coin:BNB" && t.quantity === -0.01));
  assert.doesNotMatch(r.warnings.join(" "), /BNB: Binance reports/);
});

test("Simple Earn rewards use the shared reward basis and are internal, as Kraken's", () => {
  const r = mapBinance(input({ balances: [{ asset: "ETH", free: "0.1" }], prices: { ETH: 20 },
    rewards: [{ id: "rw", asset: "ETH", amount: "0.1", time }], closes: { ETH: { [date]: 10 } } }));
  assert.equal(r.transactions[0]!.amount, 0);
  /* No money moved, so nothing is left to categorise: as a countable row it sat in
     Uncategorised for ever, one per daily payout. Lot basis and returns read the
     reward from its REWARD prefix and quantity, never from is_internal. */
  assert.equal(r.transactions[0]!.isInternal, true);
  assert.match(r.transactions[0]!.description, /^REWARD /);
  assert.equal(r.holdings[0]!.costBasis, 1, "rewardBasis costs the lot at the arrival-day close");
});

test("an earlier reward and Convert acquisition sort before a later disposal", () => {
  const r = mapBinance(input({ balances: [{ asset: "BTC", free: "0" }, { asset: "ETH", free: "0" }], prices: { BTC: 1, ETH: 1 },
    convert: [{ id: "earlier", fromAsset: "EUR", toAsset: "ETH", fromAmount: "10", toAmount: "1", time }],
    trades: [trade({ id: 99, symbol: "ETHEUR", baseAsset: "ETH", isBuyer: false, qty: "1", quoteQty: "10", time: time + 1000 }),
      trade({ id: 100, isBuyer: false, qty: "0.1", quoteQty: "10", time: time + 1000 })],
    rewards: [{ id: "earlier", asset: "BTC", amount: "0.1", time }], closes: { BTC: { [date]: 10 } } }));
  assert.deepEqual(r.transactions.map((t) => t.externalId), ["convert-earlier-coin", "reward-earlier", "ETHEUR-99", "BTCEUR-100"]);
  assert.doesNotMatch(r.warnings.join(" "), /refus/i);
});

test("fiat withdrawals are internal; coin withdrawals do not price a disposal", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0" }],
    trades: [trade({ qty: "0.3", quoteQty: "30" })],
    withdrawals: [{ id: "wf", asset: "EUR", amount: "25", time }, { id: "wc", asset: "BTC", amount: "0.3", time }],
  }));
  const fiat = r.transactions.find((t) => t.externalId === "withdrawal-wf")!;
  assert.equal(fiat.amount, -25);
  assert.equal(fiat.isInternal, true);
  assert.equal(r.transactions.some((t) => t.externalId === "wc"), false);
  assert.match(r.warnings.join(" "), /1 coin withdrawal was not priced/);
  assert.match(r.warnings.join(" "), /BTC: Binance reports 0 held; trades explain 0.3/);
});

test("fiat deposit, coin deposit, and BTC quote skip preserve what is and is not priced", () => {
  const r = mapBinance(input({ deposits: [{ id: "same", asset: "EUR", amount: "20", time }, { id: "coin", asset: "ADA", amount: "1", time }],
    trades: [trade({ id: 8, symbol: "ETHBTC", baseAsset: "ETH", quoteAsset: "BTC" })],
    rewards: [], withdrawals: [],
    balances: [{ asset: "ADA", free: "1" }], prices: {},
  }));
  const deposit = r.transactions.find((t) => t.externalId === "deposit-same")!;
  assert.equal(deposit.isInternal, true);
  assert.match(r.warnings.join(" "), /1 coin deposit came in with no recorded cost/);
  assert.match(r.warnings.join(" "), /1 coin-for-coin swap was not imported/);
});

test("Spot, Funding, and Earn balances sum into one holding", () => {
  const r = mapBinance(input({ balances: [{ asset: "ETH", free: "1", locked: "2", funding: "3", earnFlexible: "4", earnLocked: "5" }], prices: { ETH: 2 } }));
  assert.equal(r.holdings.find((h) => h.name === "ETH")!.shares, 15);
});

test("both excess and deficient trade explanations are warned, never hidden", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.2" }, { asset: "ETH", free: "0.05" }],
    trades: [trade({ id: 1, qty: "0.1" }), trade({ id: 2, baseAsset: "ETH", quoteAsset: "EUR", symbol: "ETHEUR", qty: "0.1", quoteQty: "5" })],
  }));
  assert.match(r.warnings.join(" "), /BTC: Binance reports 0.2 held; trades explain 0.1/);
  assert.match(r.warnings.join(" "), /ETH: Binance reports 0\.05 held; trades explain 0/);
});

test("A WARNING STATES COIN UNITS AS BINANCE WOULD, not as a float sum prints them", () => {
  /* Lots summed in floating point printed "trades explain 0.4600000000000364": a figure
     the reader cannot match against anything Binance shows. Eight places is a satoshi. */
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.3" }],
    trades: [trade({ id: 1, qty: "1.1", quoteQty: "110" }), trade({ id: 2, qty: "0.9", quoteQty: "90", isBuyer: false, time: time + 1 })],
  }));
  const line = r.warnings.find((w) => w.startsWith("BTC:"))!;
  assert.match(line, /trades explain 0\.2\./);
  assert.doesNotMatch(line, /\d{9,}/);
});

test("external IDs are stable across repeated mapping", () => {
  const source = input({ trades: [trade({ id: 123, symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "10" })], fx: { [date]: usdEur } });
  assert.deepEqual(mapBinance(source).transactions.map((t) => t.externalId), ["BTCUSDT-123", "BTCUSDT-123-stable"]);
});

test("an unpriced and uncosted holding is retained at nothing with a warning", () => {
  const r = mapBinance(input({ balances: [{ asset: "DOGE", free: "10" }], prices: {} }));
  const doge = r.holdings.find((h) => h.name === "DOGE")!;
  assert.equal(doge.value, 0);
  assert.equal(doge.costBasis, undefined);
  assert.match(r.warnings.join(" "), /DOGE.*carried at nothing/i);
  assert.equal(r.holdingsComplete, true);
});

test("every used account exists, unused zero fiat balances do not, and external IDs are namespaced", () => {
  const r = mapBinance(input({ trades: [trade({ id: 7, symbol: "BTCUSD", quoteAsset: "USD", quoteQty: "10" })],
    fiat: [{ id: "7", asset: "EUR", amount: "1", time, kind: "deposit" }],
    deposits: [{ id: "7", asset: "EUR", amount: "1", time }], withdrawals: [{ id: "7", asset: "EUR", amount: "1", time }],
    rewards: [{ id: "7", asset: "ETH", amount: "1", time }], closes: { ETH: { [date]: 1 } }, balances: [{ asset: "GBP", free: "0" }] }));
  assert.ok(r.accounts.some((a) => a.externalId === "binance-USD"));
  assert.ok(!r.accounts.some((a) => a.externalId === "binance-GBP"));
  assert.deepEqual(r.transactions.map((t) => t.externalId), ["BTCUSD-7", "fiat-7", "deposit-7", "withdrawal-7", "reward-7"]);
});

test("USD and EUR buys or sells leave non-reporting-currency coin basis incomplete", () => {
  const r = mapBinance(input({ trades: [
    trade({ id: 1, symbol: "BTCEUR", quoteAsset: "EUR" }),
    trade({ id: 2, symbol: "BTCUSD", quoteAsset: "USD", isBuyer: true }),
    trade({ id: 3, symbol: "BTCUSD", quoteAsset: "USD", isBuyer: false }),
  ], balances: [{ asset: "BTC", free: "0.1" }] }));
  assert.equal(r.holdings.find((h) => h.name === "BTC")!.costBasis, undefined);
});

test("EURUSDT is a reverse fiat trade and never invents coin:EUR", () => {
  const r = mapBinance(input({ trades: [trade({ id: 4, symbol: "EURUSDT", baseAsset: "EUR", quoteAsset: "USDT", qty: "100", quoteQty: "108" })], fx: { [date]: usdEur } }));
  assert.ok(!r.transactions.some((t) => t.securityIsin === "coin:EUR"));
  assert.ok(r.transactions.some((t) => t.securityIsin === "coin:USDT"));
});

test("A FIAT-FOR-STABLECOIN TRADE BOOKS THE FIAT BINANCE RECORDED, not an FX estimate of it", () => {
  /* 100 EUR bought for 108 USDT, 0.1 EUR commission. The euros credited are Binance's own
     qty less its fee; 108 × 0.92 = 99.36 was an estimate of a figure the exchange recorded. */
  const r = mapBinance(input({ trades: [trade({ id: 5, symbol: "EURUSDT", baseAsset: "EUR", quoteAsset: "USDT",
    qty: "100", quoteQty: "108", isBuyer: true, commission: "0.1", commissionAsset: "EUR" })], fx: { [date]: usdEur } }));
  const row = r.transactions.find((t) => t.securityIsin === "coin:USDT")!;
  assert.deepEqual([row.accountExternalId, row.amount, row.currency, row.quantity], ["binance-EUR", 99.9, "EUR", -108]);
});

test("A GBP-FOR-STABLECOIN TRADE IS BOOKED IN THE GBP ACCOUNT, not the reporting one", () => {
  const r = mapBinance(input({ trades: [trade({ id: 6, symbol: "GBPUSDT", baseAsset: "GBP", quoteAsset: "USDT",
    qty: "100", quoteQty: "127", isBuyer: true, commission: "0", commissionAsset: "GBP" })], fx: { [date]: usdEur } }));
  const row = r.transactions.find((t) => t.securityIsin === "coin:USDT")!;
  assert.deepEqual([row.accountExternalId, row.amount, row.currency], ["binance-GBP", 100, "GBP"]);
  assert.ok(r.accounts.some((a) => a.externalId === "binance-GBP"));
});

test("reward summary is routine", async () => {
  const { gradeWarnings } = await import("../../warnings");
  const r = mapBinance(input({ rewards: [{ id: "r", asset: "ETH", amount: "1", time }], closes: { ETH: { [date]: 1 } } }));
  assert.equal(gradeWarnings(r.warnings).at(-1)?.grade, "routine");
});

test("coin-for-coin swaps from trades and Convert are one counted line, not a line each", () => {
  const r = mapBinance(input({
    trades: [trade({ id: 1, symbol: "ETHBTC", baseAsset: "ETH", quoteAsset: "BTC" }), trade({ id: 2, symbol: "ETHBTC", baseAsset: "ETH", quoteAsset: "BTC" })],
    convert: [{ id: "s", fromAsset: "BTC", toAsset: "ETH", fromAmount: "0.01", toAmount: "0.2", time }],
  }));
  const lines = r.warnings.filter((w) => /coin-for-coin/.test(w));
  assert.equal(lines.length, 1, r.warnings.join(" | "));
  assert.match(lines[0]!, /^3 coin-for-coin swaps/);
});

test("coin deposits, coin withdrawals and unpriced Earn rewards are each one counted line", () => {
  const r = mapBinance(input({
    deposits: [{ id: "a", asset: "ADA", amount: "1", time }, { id: "b", asset: "ADA", amount: "2", time }],
    withdrawals: [{ id: "c", asset: "BTC", amount: "0.1", time }, { id: "d", asset: "BTC", amount: "0.2", time }],
    rewards: [{ id: "e", asset: "ETH", amount: "1", time }, { id: "f", asset: "ETH", amount: "2", time }],
    closes: {},
  }));
  const said = r.warnings.join(" | ");
  assert.match(said, /2 coin deposits came in with no recorded cost/);
  assert.match(said, /2 coin withdrawals were not priced/);
  assert.match(said, /2 Simple Earn rewards had no positive amount or price for their day/);
  assert.equal(r.warnings.length, 3, said);
});

test("the new summaries are checks: a swap, deposit or unpriced reward is not routine", async () => {
  const { gradeWarnings } = await import("../../warnings");
  const r = mapBinance(input({
    trades: [trade({ id: 1, symbol: "ETHBTC", baseAsset: "ETH", quoteAsset: "BTC" })],
    deposits: [{ id: "a", asset: "ADA", amount: "1", time }],
    rewards: [{ id: "e", asset: "ETH", amount: "1", time }],
    closes: {},
  }));
  const graded = gradeWarnings(r.warnings);
  assert.ok(graded.length >= 3, r.warnings.join(" | "));
  assert.ok(graded.every((w) => w.grade === "check"), JSON.stringify(graded));
});

test("A COIN HOLDING HAS NO ISIN, so it is the same security as its trades", () => {
  /* Found on a real account: holdings carried isin "coin:BETH". securityKeyFor uppercases an
     ISIN, so the holding became COIN:BETH while its trades were coin:BETH, two securities for one
     coin, and correcting the coin's listing answered "No such instrument". Kraken leaves the
     ISIN out and lets the price sync mint the key from assetClass and symbolHint. */
  const r = mapBinance(input({ balances: [{ asset: "BTC", free: "0.1" }], trades: [trade()] }));
  const btc = r.holdings.find((h) => h.name === "BTC")!;
  assert.equal(btc.isin, undefined);
  assert.equal(securityKeyFor(btc), "coin:BTC");
  assert.ok(r.transactions.some((t) => t.securityIsin === securityKeyFor(btc)));
});

/* ---------------------------------------------------------------------------
   A FILL IS A TRADE, SO THE CASHFLOW QUERIES FOLD IT.

   Only the third-asset fee row carried `movement: "trade"`. A fill left it null, so
   `monthly-income.sql` read a sale as income and `monthly-spend.sql` read a buy as
   saving at full value: a crypto swap showed up as both. ADR-0032 is unchanged —
   a stablecoin fill is still costed at the recorded quote — only the row's KIND
   is now stated.
--------------------------------------------------------------------------- */

test("every fill carries movement trade, including the stablecoin leg and the card buy", () => {
  const fiat = mapBinance(input({ trades: [trade(), trade({ id: 2, isBuyer: false })] }));
  assert.deepEqual(fiat.transactions.map((t) => t.movement), ["trade", "trade"]);

  const stable = mapBinance(input({
    trades: [trade({ id: 3, symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "100", commissionAsset: "USDT" })],
    fx: { [date]: usdEur },
  }));
  assert.equal(stable.transactions.length, 2);
  assert.ok(stable.transactions.every((t) => t.movement === "trade"),
    "the stablecoin leg is half of one trade and must fold with the coin leg");

  const card = mapBinance(input({ fiat: [{ id: "c", asset: "EUR", amount: "100", cryptoAsset: "BTC", cryptoAmount: "0.001", time, kind: "card" }] }));
  assert.equal(card.transactions.find((t) => t.externalId === "fiat-c-trade")!.movement, "trade");
});

test("movement trade does not change how a stablecoin fill is costed (ADR-0032)", () => {
  const r = mapBinance(input({
    balances: [{ asset: "BTC", free: "0.1" }, { asset: "USDT", free: "0" }],
    trades: [trade({ id: 9, symbol: "BTCUSDT", quoteAsset: "USDT", quoteQty: "100" })],
    fx: { [date]: usdEur },
  }));
  const btc = r.transactions.find((t) => t.securityIsin === "coin:BTC")!;
  assert.deepEqual([btc.quantity, btc.amount, btc.pricePerShare], [0.1, -92, 920]);
});

test("a fiat balance is never minted as a coin: BRL and the other common fiats", () => {
  for (const asset of ["BRL", "MXN", "TRY", "PLN"]) {
    const r = mapBinance(input({ balances: [{ asset, free: "6000" }] }));
    assert.equal(r.holdings.some((h) => h.name === asset), false, `${asset} became a holding`);
    assert.ok(r.accounts.some((a) => a.externalId === `binance-${asset}` && a.balance === 6000), `${asset} has no cash account`);
  }
  const brl = mapBinance(input({
    trades: [trade({ symbol: "BTCBRL", quoteAsset: "BRL", quoteQty: "500", commissionAsset: "BRL" })],
  }));
  assert.equal(brl.transactions[0]!.accountExternalId, "binance-BRL");
  assert.equal(brl.transactions[0]!.currency, "BRL");
  assert.equal(brl.holdings.some((h) => h.name === "BRL"), false);
});
