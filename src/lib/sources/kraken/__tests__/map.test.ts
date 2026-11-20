import assert from "node:assert/strict";
import { test } from "node:test";
import { coinCode, mapKraken, quoteOf, type LedgerEntry, type MapInput } from "../map";

/* ---------------------------------------------------------------------------
   Kraken's balances and ledger, turned into accounts, trades and positions.

   PURE, AND THIS IS THE AGREED SEAM. Every way this source goes wrong produces
   a believable number rather than an error — a fee counted twice, a coin filed
   under a code the pricer has never heard of, a staked balance counted as a
   second coin, an uncosted position reporting its whole value as gain — and
   none of those is catchable by a type or visible on a screen. So the whole
   decision is a function over literals, and the network is somebody else.

   THE SHAPES ARE THE DOCUMENTED ONES, fetched 2026-09-30 from
   docs.kraken.com/api/docs/rest-api/get-ledgers-info and get-asset-info:
   amounts are STRINGS, `time` is float unix seconds, and the fee is SEPARATE
   from the amount — the example's GBP leg is `-24.5000` with a `0.0490` fee.
   That is the opposite of bunq's export, where the fee sits inside the source
   amount, and the one thing most likely to be got wrong by analogy.
--------------------------------------------------------------------------- */

/* KFEE → FEE IS THE LIVE ENDPOINT'S ANSWER, checked 2026-10-01. It was missing
   from this fixture, which is exactly how the fee-credit guard came to test
   the fallback path instead of the real one — and passed. */
const ALT = { XXBT: "XBT", XETH: "ETH", ZEUR: "EUR", ZUSD: "USD", SOL: "SOL", XXDG: "XDG", KFEE: "FEE" };

let seq = 0;
const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
  id: `L${++seq}`, refid: "R", time: 1_767_355_200, type: "trade", subtype: "",
  aclass: "currency", asset: "ZEUR", amount: "0", fee: "0", balance: "0", ...over,
});

/** A spot trade: the two legs Kraken writes for one fill, sharing a refid. */
const trade = (refid: string, time: number, fiat: [string, string, string], coin: [string, string, string]) => [
  entry({ refid, time, asset: fiat[0], amount: fiat[1], fee: fiat[2] }),
  entry({ refid, time, asset: coin[0], amount: coin[1], fee: coin[2] }),
];

const input = (over: Partial<MapInput> = {}): MapInput => ({
  balances: {}, ledger: [], altnames: ALT, prices: {}, closes: {}, quote: "EUR", asOf: "2026-09-30", ...over,
});

/* ------------------------------ asset codes ------------------------------ */

test("KRAKEN'S LEGACY CODES BECOME THE TICKERS THE PRICER KNOWS", () => {
  /* The app prices a coin by `coin:BTC` against Binance. Kraken calls Bitcoin
     XXBT, whose altname is XBT — neither of which any pair on Binance uses. A
     coin filed as `coin:XBT` resolves to nothing and sits at cost for ever,
     which is the silent failure `prices/routing.ts` is arranged against. */
  assert.deepEqual(coinCode("XXBT", ALT), { code: "BTC", fiat: false });
  assert.deepEqual(coinCode("XXDG", ALT), { code: "DOGE", fiat: false });
  assert.deepEqual(coinCode("XETH", ALT), { code: "ETH", fiat: false });
  assert.deepEqual(coinCode("ZEUR", ALT), { code: "EUR", fiat: true });
  assert.deepEqual(coinCode("SOL", ALT), { code: "SOL", fiat: false });
});

test("A STAKED OR EARNING BALANCE IS THE SAME COIN, not a second one", () => {
  /* Kraken reports what is earning under suffixed codes — `ETH.F` for
     flexible earn, `DOT.S` for staked, `ETH2.S` for the old beacon-chain
     stake. Each is the same asset in a different state. Read as distinct
     coins they would be priced separately, fail to resolve, and split one
     position into several on the Portfolio screen. */
  assert.equal(coinCode("ETH.F", ALT).code, "ETH");
  assert.equal(coinCode("XBT.M", ALT).code, "BTC");
  assert.equal(coinCode("ETH2.S", ALT).code, "ETH");
  assert.equal(coinCode("ETH2", ALT).code, "ETH");
});

/* --------------------------------- trades -------------------------------- */

test("A BUY IS ONE TRADE: cash out gross of the fee, coin in, at the execution price", () => {
  /* €1,000 bought 0.01 BTC and a €2.60 fee was charged on top. The cash that
     left is €1,002.60 and the execution price is €100,000 — dividing the gross
     by the quantity would give €100,260, 0.26% high and wrong for as long as
     the position is held. */
  const r = mapKraken(input({
    ledger: trade("TBUY", 1_767_355_200, ["ZEUR", "-1000.0000", "2.6000"], ["XXBT", "0.0100000000", "0"]),
  }));

  assert.equal(r.transactions.length, 1, "two ledger legs must be one trade, not two rows");
  const t = r.transactions[0]!;
  assert.equal(t.externalId, "TBUY", "the trade is keyed on the refid its two legs share");
  assert.equal(t.accountExternalId, "spot-EUR");
  assert.equal(t.date, "2026-01-02");
  assert.equal(t.amount, -1002.6, "the fee is separate in Kraken's ledger and has to be added");
  assert.equal(t.currency, "EUR");
  assert.equal(t.securityIsin, "coin:BTC");
  assert.equal(t.quantity, 0.01);
  assert.equal(t.pricePerShare, 100_000, "the price is the execution price, not gross over quantity");
  assert.match(t.description, /^BUY BTC /,
    "the leading BUY is what the seed rule reads to keep a purchase out of spending");
});

test("A SELL IS SIGNED THE OTHER WAY, and the fee comes off what arrived", () => {
  const r = mapKraken(input({
    ledger: trade("TSELL", 1_767_355_200, ["ZEUR", "500.0000", "1.3000"], ["XXBT", "-0.0050000000", "0"]),
  }));
  const t = r.transactions[0]!;
  assert.equal(t.amount, 498.7);
  assert.equal(t.quantity, -0.005, "a disposal must carry a negative quantity");
  assert.equal(t.pricePerShare, 100_000);
  assert.match(t.description, /^SELL BTC /);
});

test("A FEE CHARGED IN THE COIN COMES OFF THE QUANTITY RECEIVED", () => {
  /* Kraken can take the fee in the base asset: 0.0100 BTC bought, 0.00002
     BTC fee, so 0.00998 BTC actually arrives. Ignoring it overstates the
     position by the fee on every such buy, and the reconstructed quantity
     drifts away from the reported balance a little further each time. */
  const r = mapKraken(input({
    ledger: trade("TFEE", 1_767_355_200, ["ZEUR", "-1000.0000", "0"], ["XXBT", "0.0100000000", "0.0000200000"]),
  }));
  assert.equal(r.transactions[0]!.quantity, 0.00998);
  assert.equal(r.transactions[0]!.amount, -1000);
});

test("A COIN-FOR-COIN TRADE IS REFUSED BY NAME rather than given an invented euro value", () => {
  /* BTC for ETH has no fiat leg. Valuing it would mean pricing both sides at a
     rate nobody recorded, which is arithmetic this app does not do by guess.
     It is counted and named, and the rest of the ledger still imports. */
  const r = mapKraken(input({
    ledger: [
      entry({ refid: "TSWAP", asset: "XXBT", amount: "-0.0100000000" }),
      entry({ refid: "TSWAP", asset: "XETH", amount: "0.3000000000" }),
    ],
  }));
  assert.equal(r.transactions.length, 0);
  assert.ok(r.warnings.some((w) => /1 coin-for-coin trade/.test(w)), r.warnings.join(" | "));
});

/* --------------------------- deposits and others -------------------------- */

test("A FIAT DEPOSIT IS AN INTERNAL TRANSFER, so the bank's debit nets against it", () => {
  /* The money came from the reader's own bank. Marked internal here, it is the
     corroborating side `lib/transfers.ts` needs to net the matching debit on
     the bank account — without it, funding the exchange reads as spending on
     one side and as income on the other. */
  const r = mapKraken(input({
    ledger: [entry({ id: "LDEP", refid: "QDEP", type: "deposit", asset: "ZEUR", amount: "2000.0000", fee: "0" })],
  }));
  const t = r.transactions[0]!;
  assert.equal(t.amount, 2000);
  assert.equal(t.isInternal, true, "a deposit from the reader's own bank is not income");
  assert.equal(t.externalId, "LDEP");
});

test("A FIAT WITHDRAWAL IS INTERNAL TOO, and its fee is money gone", () => {
  const r = mapKraken(input({
    ledger: [entry({ id: "LWD", refid: "QWD", type: "withdrawal", asset: "ZEUR", amount: "-500.0000", fee: "0.0900" })],
  }));
  assert.equal(r.transactions[0]!.amount, -500.09);
  assert.equal(r.transactions[0]!.isInternal, true);
});

test("ENTRIES WITH NO CASH MEANING ARE COUNTED BY KIND, not dropped in silence", () => {
  /* Earn allocations, coin moved in from a wallet: none is a purchase, and
     none has a price the app can defend. They still change the reported
     balance, which is why the positions stay right — but a reader needs to be
     told the trade history does not explain every coin. */
  const r = mapKraken(input({
    ledger: [
      entry({ refid: "E1", type: "earn", asset: "ETH.F", amount: "0.5" }),
      entry({ refid: "D1", type: "deposit", asset: "XXBT", amount: "0.2" }),
    ],
  }));
  assert.equal(r.transactions.length, 0);
  const said = r.warnings.join(" | ");
  assert.match(said, /1 earn/);
  assert.match(said, /1 coin deposit/);
});

/* -------------------------------- rewards -------------------------------- */

/* THE SHAPE IS THE LIVE ENDPOINT'S, observed 2026-10-02 on two payouts
   (khipu-private#31's first criterion; amounts here are invented). One row per
   payout, `type: "staking"` with an EMPTY subtype, against the SPOT code —
   `XETH`, `SOL`, no `.S` suffix — with Kraken's commission in the coin as a
   separate `fee`, the same layout as a trade leg. What arrived is
   `amount - fee`. */
const reward = (id: string, asset: string, amount: string, fee: string, time = 1_790_852_433.34) =>
  entry({ id, refid: `E${id}`, time, type: "staking", subtype: "", asset, amount, fee });

test("A STAKING REWARD IS A COIN ARRIVING AT ITS MARKET VALUE, with no money moving (khipu-private#31)", () => {
  /* GLOSSARY.md § Reward: income at market value on the day it arrived, which
     becomes the lot's basis, and NOT a contribution. So the row moves no cash
     — amount 0, which is also what keeps it out of the performance walk's
     flows — and carries the day's close as its price, which is the basis. */
  const r = mapKraken(input({
    ledger: [reward("LR1", "XETH", "0.0001000000", "0.0000300000")],
    closes: { ETH: { "2026-10-01": 3500 } },
  }));
  assert.equal(r.transactions.length, 1, r.warnings.join(" | "));
  const t = r.transactions[0]!;
  assert.equal(t.externalId, "LR1", "keyed by the ledger id, so a re-sync cannot double it");
  assert.equal(t.amount, 0, "a reward written with money is a contribution or cash income");
  assert.equal(t.quantity, 0.00007, "the commission was not taken off what arrived");
  assert.equal(t.pricePerShare, 3500);
  assert.equal(t.currency, "EUR");
  assert.equal(t.securityIsin, "coin:ETH");
  assert.equal(t.accountExternalId, "spot-EUR");
  assert.equal(t.isInternal, true, "a zero-money row would sit in Uncategorised for ever");
  assert.match(t.description, /^REWARD ETH /, "the leading word is what marks it");
  assert.doesNotMatch(r.warnings.join(" | "), /Not imported/, "an imported reward was also reported as skipped");
});

test("A REWARDED POSITION IS EXPLAINED, at what each part cost", () => {
  /* 0.3 ETH bought for €900, plus 0.2 that arrived as reward on a day it
     closed at €3,000. Every unit is now accounted for, so the position has a
     stated cost — €900 + €600 — instead of the reward being carried at today's
     market as an unknown. */
  const r = mapKraken(input({
    balances: { XETH: "0.5000000000" },
    ledger: [
      ...trade("TE", 1_735_732_800, ["ZEUR", "-900.0000", "0"], ["XETH", "0.3000000000", "0"]),
      reward("LR2", "XETH", "0.2000000000", "0", 1_738_411_200),
    ],
    prices: { ETH: 4000 },
    closes: { ETH: { "2025-02-01": 3000 } },
  }));
  const eth = r.holdings.find((h) => h.name === "ETH")!;
  assert.equal(eth.costBasis, 1500, "the reward entered the cost at zero or at today's price");
  assert.equal(eth.value, 1500);
  assert.equal(eth.marketValue, 2000);
  assert.doesNotMatch(r.warnings.join(" | "), /carried at market/);
  assert.match(r.warnings.join(" | "), /1 staking reward .*market value on the day/);
});

test("A REWARD WITH NO PRICE FOR ITS DAY IS REFUSED BY NAME, never given a zero basis", () => {
  const r = mapKraken(input({
    balances: { SOL: "0.0004000000" },
    ledger: [reward("LR3", "SOL", "0.0005000000", "0.0001000000")],
    prices: { SOL: 150 },
  }));
  assert.equal(r.transactions.length, 0);
  const said = r.warnings.join(" | ");
  assert.match(said, /1 staking reward with no SOL price for the day it arrived/, said);
  // And the position falls back to what it did before khipu-private#31: carried at market.
  assert.equal(r.holdings[0]!.costBasis, undefined);
});

test("ONLY THE OBSERVED SHAPE IS A REWARD: a subtype, a fiat or an outflow is named instead", () => {
  /* Nothing but the empty-subtype coin credit has been seen. A guessed layout
     yields a plausible number rather than an error — the bunq lesson — so
     every other `staking` row keeps being counted and named, unread. */
  const r = mapKraken(input({
    ledger: [
      reward("LS1", "XETH", "0.1000000000", "0"),
      { ...reward("LS2", "XETH", "0.1000000000", "0"), subtype: "allocation" },
      reward("LS3", "ZEUR", "1.0000", "0"),
      reward("LS4", "XETH", "-0.1000000000", "0"),
    ],
    closes: { ETH: { "2026-10-01": 3500 } },
  }));
  assert.deepEqual(r.transactions.map((t) => t.externalId), ["LS1"]);
  assert.match(r.warnings.join(" | "), /3 staking entries/);
});

/* -------------------------------- positions ------------------------------ */

test("A POSITION FULLY EXPLAINED BY TRADES CARRIES ITS FIFO COST", () => {
  /* Two buys, one partial sell. FIFO consumes the first lot first, so what is
     left is 0.005 of the first lot at €100,000 and all of the second at
     €120,000: €500 + €1,200 = €1,700. An average would say €1,733.33. */
  const r = mapKraken(input({
    balances: { XXBT: "0.0150000000", ZEUR: "100.0000" },
    ledger: [
      ...trade("T1", 1_735_732_800, ["ZEUR", "-1000.0000", "0"], ["XXBT", "0.0100000000", "0"]),
      ...trade("T2", 1_738_411_200, ["ZEUR", "-1200.0000", "0"], ["XXBT", "0.0100000000", "0"]),
      ...trade("T3", 1_741_000_000, ["ZEUR", "550.0000", "0"], ["XXBT", "-0.0050000000", "0"]),
    ],
    prices: { BTC: 110_000 },
  }));

  const btc = r.holdings.find((h) => h.name === "BTC");
  assert.ok(btc, "no BTC position");
  assert.equal(btc.shares, 0.015, "the position is the REPORTED balance, not a reconstruction");
  assert.equal(btc.costBasis, 1700, "FIFO leaves €1,700 of cost; an average would say €1,733");
  assert.equal(btc.value, 1700, "`value` is the cost base by convention");
  assert.equal(btc.marketValue, 1650);
  assert.equal(btc.assetClass, "crypto");
  assert.equal(btc.symbolHint, "BTC");
  assert.equal(btc.isin, undefined, "a coin has no ISIN, and the key is minted from its class");
});

test("UNITS NO TRADE EXPLAINS ARE CARRIED AT MARKET, AND ONLY THOSE UNITS", () => {
  /* 0.5 ETH held, 0.3 bought for €900: the other 0.2 arrived by staking or a
     transfer in that no row explains, so nothing says what it cost. Two
     wrong answers were available:

       a zero basis for the 0.2 — reads as pure gain for ever;
       the whole position at market — drops the €900 that IS known, and a
       position with a large real gain reports roughly none.

     So the known part keeps its FIFO cost and only the unknown part is carried
     at market, which claims no gain for it either way. At €4,000 that is €900
     + 0.2 × €4,000 = €1,700 — neither the €900 cost nor the €2,000 value. */
  const r = mapKraken(input({
    balances: { XETH: "0.3000000000", "ETH.F": "0.2000000000" },
    ledger: trade("TE", 1_735_732_800, ["ZEUR", "-900.0000", "0"], ["XETH", "0.3000000000", "0"]),
    prices: { ETH: 4000 },
  }));
  const eth = r.holdings.filter((h) => h.name === "ETH");
  assert.equal(eth.length, 1, "the earning balance was counted as a second ETH position");
  assert.equal(eth[0]!.shares, 0.5, "spot and earn together are the position");
  assert.equal(eth[0]!.costBasis, undefined, "a pure cost was claimed for coins no trade explains");
  assert.equal(eth[0]!.value, 1700, "the known €900 was discarded, or the unknown 0.2 got a zero basis");
  assert.equal(eth[0]!.marketValue, 2000);
  assert.ok(r.warnings.some((w) => /0\.2 ETH/.test(w)), r.warnings.join(" | "));
});

test("A LARGE REAL GAIN SURVIVES A SMALL STAKING REWARD", () => {
  /* The review's case: 1 BTC bought at €10,000, now €100,000, plus 0.001 BTC
     of reward. Carrying the WHOLE position at market would report a 0% gain on
     a tenfold position. The reward is valued neutrally; the purchase keeps its
     cost, so the gain the reader actually made is still there to see. */
  const r = mapKraken(input({
    balances: { XXBT: "1.0010000000" },
    ledger: trade("TB", 1_735_732_800, ["ZEUR", "-10000.0000", "0"], ["XXBT", "1.0000000000", "0"]),
    prices: { BTC: 100_000 },
  }));
  const btc = r.holdings[0]!;
  assert.equal(btc.value, 10_100, "€10,000 of known cost plus €100 of reward at market");
  assert.ok(btc.marketValue! - btc.value > 89_000, "the tenfold gain was erased");
});

test("WHEN TRADES EXPLAIN MORE THAN IS HELD, the warning says the coins left", () => {
  /* 1 ETH bought, 0.4 withdrawn to a wallet: the history explains more than
     the balance. "−0.4 arrived another way" tells the reader the opposite of
     what happened. The FIFO cost of what is left is still stated as unknown,
     because which units left is not something a withdrawal says. */
  const r = mapKraken(input({
    balances: { XETH: "0.6000000000" },
    ledger: trade("TW", 1_735_732_800, ["ZEUR", "-3000.0000", "0"], ["XETH", "1.0000000000", "0"]),
    prices: { ETH: 3000 },
  }));
  const said = r.warnings.join(" | ");
  assert.doesNotMatch(said, /-0\.4 arrived/, "a negative quantity was said to have arrived");
  assert.match(said, /0\.4 .*left/, said);
});

test("SAME-DAY TRADES REPLAY IN THE ORDER THEY HAPPENED, not the order Kraken lists them", () => {
  /* The ledger arrives newest first. `buildLots` sorts by date and keeps the
     given order within a day, so a morning buy and an afternoon sell handed
     over newest-first replay the sell first: it finds too little to consume,
     is refused, and the position loses its cost. The review's case, exactly. */
  const DAY = 1_767_312_000;
  const r = mapKraken(input({
    balances: { XXBT: "0.3000000000" },
    ledger: [
      // newest first, as Kraken sends it
      ...trade("SELL", DAY + 15 * 3600, ["ZEUR", "1200.0000", "0"], ["XXBT", "-1.2000000000", "0"]),
      ...trade("BUY2", DAY + 10 * 3600, ["ZEUR", "-1000.0000", "0"], ["XXBT", "1.0000000000", "0"]),
      ...trade("BUY1", DAY - 86_400, ["ZEUR", "-500.0000", "0"], ["XXBT", "0.5000000000", "0"]),
    ],
    prices: { BTC: 1000 },
  }));
  assert.deepEqual(r.transactions.map((t) => t.externalId), ["BUY1", "BUY2", "SELL"],
    "rows are stored newest first, so the Realised screen would replay them backwards too");
  assert.equal(r.holdings[0]!.costBasis, 300, "0.3 left from the second buy at €1,000 is €300");
});

test("FEE CREDIT IS NOT A COIN, under the name the live endpoint really gives it", () => {
  const r = mapKraken(input({ balances: { KFEE: "1000.00", XXBT: "0.1" }, prices: { BTC: 1 } }));
  assert.deepEqual(r.holdings.map((h) => h.name), ["BTC"], "fee credit was imported as a coin called FEE");
});


test("THE CASH IS AN ACCOUNT BALANCE, and fee credit is not a coin", () => {
  /* The euros waiting on the exchange are real cash and belong in net worth,
     which is why the account is a brokerage rather than custody. KFEE is
     Kraken's fee-credit balance — points, not an asset — and pricing it would
     either fail or invent a value. */
  const r = mapKraken(input({ balances: { ZEUR: "250.5000", KFEE: "1000.00" } }));
  assert.deepEqual(r.accounts.map((a) => [a.externalId, a.kind, a.currency, a.balance]),
    [["spot-EUR", "brokerage", "EUR", 250.5]]);
  assert.equal(r.holdings.length, 0, "fee credit was imported as a holding");
});

test("DUST IS NOT A POSITION", () => {
  const r = mapKraken(input({ balances: { XXBT: "0.0000000001" } }));
  assert.equal(r.holdings.length, 0);
});

/* --------------------------- the quote currency --------------------------- */

test("POSITIONS ARE COSTED IN THE FIAT THE READER TRADES IN", () => {
  /* A cost is only a number in one currency. Someone who funds and trades in
     euros but keeps a few dollars on the side still has euro positions; costing
     them in dollars would convert every lot at a rate nobody recorded. */
  const ledger = [
    ...trade("A", 1, ["ZEUR", "-10", "0"], ["XXBT", "0.0001", "0"]),
    ...trade("B", 2, ["ZEUR", "-10", "0"], ["XXBT", "0.0001", "0"]),
    ...trade("C", 3, ["ZUSD", "-10", "0"], ["XXBT", "0.0001", "0"]),
  ];
  assert.equal(quoteOf({ ZUSD: "5000", ZEUR: "10" }, ledger, ALT), "EUR",
    "the fiat with the larger balance won over the one actually traded in");
});

test("with no trades, the fiat actually held; with neither, it says EUR rather than guessing", () => {
  assert.equal(quoteOf({ ZUSD: "40", ZEUR: "10" }, [], ALT), "USD");
  /* Coins deposited from a wallet and never traded, with no cash: there is no
     evidence at all. EUR is a stated default, not an inference, and the price
     sync revalues every coin in the app's own base currency regardless. */
  assert.equal(quoteOf({ XXBT: "0.1" }, [], ALT), "EUR");
});

test("THE ACCOUNT POSITIONS ATTACH TO EXISTS EVEN WITH NOTHING IN IT", () => {
  /* Last coin sold, no cash left: the importer's replace is scoped to the
     accounts an import resolves, so without this account the sold coin would
     survive the very replace that is meant to clear it. */
  const r = mapKraken(input({ balances: {} }));
  assert.deepEqual(r.accounts.map((a) => a.externalId), ["spot-EUR"]);
});

test("AN INSTANT BUY FROM THE KRAKEN APP IS NAMED, not only counted", () => {
  /* `spend`/`receive` are not in Kraken's Ledgers documentation, so their fee
     layout has never been observed and they are not read as trades. The reader
     is told the likely reason their coins have no cost, in words they know. */
  const r = mapKraken(input({
    ledger: [
      entry({ refid: "I1", type: "spend", asset: "ZEUR", amount: "-50" }),
      entry({ refid: "I1", type: "receive", asset: "XXBT", amount: "0.0005" }),
    ],
  }));
  assert.equal(r.transactions.length, 0, "an unobserved layout was read by analogy");
  assert.ok(r.warnings.some((w) => /instant Buy or Convert/.test(w)), r.warnings.join(" | "));
});

test("THE DESCRIPTION READS LIKE A PRICE; THE FIELD KEEPS THE PRECISION", () => {
  /* An early sync wrote "BUY BTC 0.01287403 @ 77675.8015943726" — the
     execution price to ten decimals, in a sentence. `pricePerShare` keeps the
     full figure because returns are computed from it; the description is what
     a reader sees in Transactions, and it gets what a price looks like. */
  const r = mapKraken(input({
    ledger: trade("TP", 1_767_355_200, ["ZEUR", "-1000.0006", "0"], ["XXBT", "0.0128740300", "0"]),
  }));
  const t = r.transactions[0]!;
  assert.match(t.description, /@ 77675\.80$/, t.description);
  assert.ok(t.pricePerShare! > 77_675.80 && t.pricePerShare! < 77_675.81,
    "the stored price was rounded along with the sentence");
  // and a coin worth cents keeps enough digits to mean something
  const cheap = mapKraken(input({
    ledger: trade("TC", 1_767_355_200, ["ZEUR", "-10.0000", "0"], ["XXDG", "80.0000000000", "0"]),
  }));
  assert.match(cheap.transactions[0]!.description, /@ 0\.125$/, cheap.transactions[0]!.description);
});

test("SMALL REWARDS ARE ONE LINE, NOT A PARAGRAPH EACH", () => {
  /* Early syncs raised, per coin and on every sync: "SOL: 3.7188240516
     held, 3.71846263 explained by trades — 0.0003614216 arrived another way,
     such as staking or a transfer in, so what it cost is unknown. The part the
     trades explain keeps its cost; the rest is carried at market, so it claims
     no gain." Sixty words and ten decimals for a few cents of staking reward.
     The handling under it was right. The words were the wrong size. */
  const r = mapKraken(input({
    balances: { SOL: "3.7188240516", XETH: "0.2214318452" },
    ledger: [
      ...trade("TS", 1_735_732_800, ["ZEUR", "-450.0000", "0"], ["SOL", "3.7184626300", "0"]),
      ...trade("TE", 1_735_732_800, ["ZEUR", "-450.0000", "0"], ["XETH", "0.2214236000", "0"]),
    ],
    prices: { SOL: 121, ETH: 2210 },
  }));
  const lines = r.warnings.filter((w) => /SOL|ETH/.test(w));
  assert.equal(lines.length, 1, `one line per coin instead of one for all: ${lines.join(" | ")}`);
  const line = lines[0]!;
  assert.match(line, /0\.00036 SOL/, "the quantity is not rounded to something readable");
  assert.match(line, /0\.0000082 ETH/);
  assert.match(line, /€0\.0[0-9]|about €0/, "the total value is not stated");
  assert.doesNotMatch(line, /\d\.\d{8,}/, "a quantity is still printed to eight or more decimals");
  assert.ok(line.split(/\s+/).length < 35, `still a paragraph: ${line}`);
});
