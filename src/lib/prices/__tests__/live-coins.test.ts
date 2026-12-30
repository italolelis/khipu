import assert from "node:assert/strict";
import { test } from "node:test";
import { fxRatesFrom } from "@/lib/money/currency";
import { coinAnswer } from "../kraken-live";
import {
  buildLive, coinPairs, effectiveTotal, positionChange, sumLive, totalChange, type LiveHolding, type LivePosition,
} from "../yahoo-live";

/* ---------------------------------------------------------------------------
   Coins priced by the Server, apart from the network. Every expected figure is
   worked by hand from the bars below.
--------------------------------------------------------------------------- */

const T0 = Date.parse("2026-10-02T12:00:00.000Z");
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
/* Two 15-minute bars of a Day; the second is still being formed. */
const BARS = [
  { t: iso(0), open: 10, close: 11 },
  { t: iso(15), open: 11, close: 12 },
];
const ASOF = iso(20);

const coin = (over: Partial<LiveHolding> = {}): LiveHolding =>
  ({ key: "coin:ZZZ", name: "ZZZ", quantity: 2, cost: 15, manual: false, assetClass: "crypto", ...over });

const live = (input: Partial<Parameters<typeof buildLive>[0]> = {}) => buildLive({
  reporting: "EUR", today: "2026-10-02", rates: fxRatesFrom([]),
  holdings: [coin()], securities: [], spark: {},
  coinFeed: { range: "day", asOf: ASOF, answers: { "ZZZ/EUR": { bars: BARS } } },
  ...input,
});

test("a coin is valued in the reporting currency, each bar stamped where it ENDS and the forming one now", () => {
  const out = live();
  assert.equal(out.holdings.length, 1);
  const p = out.holdings[0]!;
  assert.deepEqual([p.key, p.name, p.symbol, p.currency, p.quantity, p.cost],
    ["coin:ZZZ", "ZZZ", "ZZZ/EUR", "EUR", 2, 15]);
  assert.deepEqual(p.points, [{ t: iso(15), price: 11, value: 22 }, { t: ASOF, price: 12, value: 24 }]);
  assert.deepEqual(p.previous, { price: 10, value: 20 }, "the first bar's OPEN: where the range began");
  assert.equal(p.session, undefined);
  assert.equal(out.coins, 1);
  assert.deepEqual(out.excluded, []);
});

test("one coin at two accounts is one line, and counted once", () => {
  const out = live({ holdings: [coin({ quantity: 2, cost: 15 }), coin({ quantity: 3, cost: 20 })] });
  assert.equal(out.holdings.length, 1);
  assert.deepEqual([out.holdings[0]!.quantity, out.holdings[0]!.cost, out.coins], [5, 35, 1]);
  assert.equal(out.holdings[0]!.points.at(-1)!.value, 60);
});

test("a coin that cannot be priced is named with the condition, keyed", () => {
  const out = live({
    holdings: [
      coin({ key: "coin:HAND", name: "HAND", manual: true }),
      coin({ key: "coin:NONE", name: "NONE", quantity: 0 }),
      coin({ key: "coin:NOPE", name: "NOPE" }),
      coin({ key: "coin:OFF", name: "OFF" }),
      coin({ key: "coin:GONE", name: "GONE" }),
    ],
    coinFeed: {
      range: "day", asOf: ASOF,
      answers: { "NOPE/EUR": { refused: "no live market in EUR" }, "OFF/EUR": { down: "503" } },
    },
  });
  assert.deepEqual(out.holdings, []);
  assert.deepEqual(out.excluded, [
    { key: "coin:HAND", name: "HAND", reason: "valued by hand — a manual figure outranks a feed" },
    { key: "coin:NONE", name: "NONE", reason: "no quantity recorded" },
    { key: "coin:NOPE", name: "NOPE", reason: "no live market in EUR" },
    { key: "coin:OFF", name: "OFF", reason: "the price feed did not answer" },
    { key: "coin:GONE", name: "GONE", reason: "the price feed did not answer" },
  ]);
  assert.equal(out.coins, 5, "held, priced or not");
});

test("a crypto-classed product with no coin key is priced as a security, and named when it cannot be", () => {
  const out = live({ holdings: [coin({ key: "XS0000000001", name: "Coin note" })] });
  assert.deepEqual(out.excluded, [{ key: "XS0000000001", name: "Coin note", reason: "no listing to price it against" }]);
});

test("securities feed down: securities are named, coins are still priced", () => {
  const out = live({
    holdings: [coin(), coin({ key: "XS0000000001", name: "Fund", assetClass: "etf" })],
    securities: [{ key: "XS0000000001", name: "Fund", symbol: "F.DE", currency: "EUR" }],
    spark: null,
  });
  assert.deepEqual(out.holdings.map((p) => p.key), ["coin:ZZZ"]);
  assert.deepEqual(out.excluded, [{ key: "XS0000000001", name: "Fund", reason: "the price feed did not answer" }]);
});

test("a stored close more than 3x from the live price is a conflict, compared in the reporting currency", () => {
  const rates = fxRatesFrom([{ quote: "USD", date: "2026-10-01", rate: 2 }]);
  const run = (close: number, currency = "EUR", r = rates) =>
    live({ rates: r, coinFeed: {
      range: "day", asOf: ASOF, answers: { "ZZZ/EUR": { bars: BARS } },
      closes: { "coin:ZZZ": { close, currency, date: "2026-10-01" } },
    } });
  assert.equal(run(4.1).holdings.length, 1, "12 is under 3x of 4.1");
  assert.equal(run(36).holdings.length, 1);
  assert.match(run(3.9).excluded[0]!.reason, /12\.00 EUR, disagrees with the stored close, 3\.90/);
  assert.equal(run(37).holdings.length, 0);
  assert.equal(run(24, "USD").holdings.length, 1, "24 USD is 12 EUR at that date");
  assert.equal(run(100, "USD").holdings.length, 0, "100 USD is 50 EUR");
  assert.equal(run(1, "JPY").holdings.length, 1, "no rate, no check");
  const tiny = live({ coinFeed: {
    range: "day", asOf: ASOF, answers: { "ZZZ/EUR": { bars: BARS.map((b) => ({ ...b, open: 0.0001, close: 0.0001234 })) } },
    closes: { "coin:ZZZ": { close: 0.00002, currency: "EUR", date: "2026-10-01" } },
  } });
  assert.match(tiny.excluded[0]!.reason, /0\.000123 EUR, disagrees with the stored close, 0\.00002$/,
    "two decimals would say 0.00 disagrees with 0.00");
});

test("the total never values a coin before its own range began", () => {
  /* A security's Friday session beside a coin whose last 24 hours start on
     Saturday: carrying the coin's opening price back to Friday would draw a
     figure from a price that did not exist yet. */
  const sec = {
    key: "S", name: "S", symbol: "S", currency: "EUR", quantity: 1, cost: 1,
    points: [{ t: iso(-1440), price: 100, value: 100 }, { t: iso(30), price: 110, value: 110 }],
    previous: { price: 90, value: 90 },
  };
  const total = sumLive([sec, ...live().holdings]);
  assert.deepEqual(total.points, [
    { t: iso(15), value: 122 }, { t: ASOF, value: 124 }, { t: iso(30), value: 134 },
  ]);
  assert.equal(total.previous, 110);
});

test("only an unknown pair is refused; a throttle, a service error or a strange body is the feed down", () => {
  assert.deepEqual(coinAnswer({ error: ["EQuery:Unknown asset pair"] }, "day", "EUR"),
    { refused: "no live market in EUR" });
  for (const body of [
    { error: ["EGeneral:Too many requests"] }, { error: ["EAPI:Rate limit exceeded"] },
    { error: ["EService:Unavailable"] }, {}, { error: [], result: { last: 0 } }, null,
  ]) assert.ok("down" in coinAnswer(body, "day", "EUR"), JSON.stringify(body));
  const ok = coinAnswer({ error: [], result: { XZZZ: [[T0 / 1000, "10", "0", "0", "11", "0", "0", 0]], last: 0 } }, "day", "EUR");
  assert.deepEqual("bars" in ok && ok.bars.map((b) => [b.open, b.close]), [[10, 11]]);
});

const stock = (points: Array<[number, number]>, previous = 90, key = "S") => ({
  key, name: key, symbol: key, currency: "EUR", quantity: 1, cost: 1,
  points: points.map(([m, v]) => ({ t: iso(m), price: v, value: v })),
  previous: { price: previous, value: previous },
});

test("with coins in the sum, nothing is totalled before the first security trades", () => {
  /* The coin's last 24 hours reach back into yesterday; carrying the fund at
     its previous close there would draw those hours at a close not yet struck. */
  const coins = live().holdings;
  const total = sumLive([stock([[30, 100]]), stock([[60, 50]], 40, "T"), ...coins]);
  assert.deepEqual(total.points, [{ t: iso(30), value: 164 }, { t: iso(60), value: 174 }]);
  assert.equal(total.previous, 150, "the change is still measured from every previous");
});

test("and with no security traded yet, only the newest instant is totalled", () => {
  const total = sumLive([stock([]), ...live().holdings]);
  assert.deepEqual(total.points, [{ t: ASOF, value: 114 }]);
  assert.equal(total.previous, 110);
});

test("an unrecorded share count on ONE account makes the whole quantity unknown", () => {
  /* Priced on the other account's quantity, the line would be part of the
     holding against the whole cost. */
  const out = live({
    holdings: [
      coin(), coin({ quantity: null }),
      coin({ key: "XS1", name: "Fund", assetClass: "etf" }), coin({ key: "XS1", name: "Fund", assetClass: "etf", quantity: null }),
    ],
    securities: [{ key: "XS1", name: "Fund", symbol: "F.DE", currency: "EUR" }],
  });
  assert.deepEqual(out.holdings, []);
  assert.deepEqual(out.excluded.map((e) => [e.name, e.reason]),
    [["ZZZ", "no quantity recorded"], ["Fund", "no share count recorded"]]);
  assert.deepEqual(coinPairs([coin(), coin({ quantity: null })], "EUR"), []);
});

test("one account with shares and no cost makes the line's cost unknown", () => {
  const out = live({ holdings: [coin(), coin({ cost: 0 })] });
  assert.equal(out.holdings[0]!.costUnknown, true);
  assert.equal(live().holdings[0]!.costUnknown, undefined);
});

test("change is in the reporting currency, and the positions' changes add up to the total's", () => {
  const usd: LivePosition = {
    key: "S", name: "S", symbol: "S", currency: "USD", quantity: 1, cost: 1,
    points: [{ t: iso(10), price: 110, value: 99 }], previous: { price: 100, value: 100 },
  };
  assert.deepEqual(positionChange(usd), { amount: -1, pct: -1.0000000000000009 },
    "up in dollars, down in euros: the amount and the percentage say the same thing");
  const c = live().holdings[0]!;
  const coinChange = positionChange(c);
  assert.ok("amount" in coinChange);
  assert.deepEqual([coinChange.amount, Math.round(coinChange.pct)], [4, 20]);
  const total = totalChange(sumLive([usd, c]));
  assert.ok("amount" in total && Math.abs(total.amount - 3) < 1e-9);
});

test("a change that cannot be measured says which condition stops it", () => {
  const p: LivePosition = { key: "S", name: "S", symbol: "S", currency: "EUR", quantity: 1, cost: 1, points: [] };
  const why = (x: ReturnType<typeof positionChange>) => ("withheld" in x ? x.withheld : "");
  assert.match(why(positionChange(p)), /no previous close/);
  assert.match(why(positionChange({ ...p, coin: true })), /no opening price/);
  assert.match(why(positionChange({ ...p, previous: { price: 1, value: 1 } })), /not traded/);
  assert.match(why(totalChange({ points: [] })), /no instant/);
  assert.match(why(totalChange({ points: [{ t: iso(0), value: 1 }] })), /at least one has none/);
});

/* ------------------- the whole portfolio, live where priced ----------------- */

test("the effective total adds what is not priced live to every point and to previous", () => {
  const out = effectiveTotal([stock([[30, 100], [60, 120]])], [1000], "day");
  assert.deepEqual(out.points, [{ t: iso(30), value: 1100 }, { t: iso(60), value: 1120 }]);
  assert.deepEqual([out.value, out.previous], [1120, 1090]);
  assert.ok("amount" in out.change);
  assert.equal(out.change.amount, 30, "the stored part moves by nothing");
  assert.ok(Math.abs(out.change.pct - (30 / 1090) * 100) < 1e-9, "against the whole previous, not the live part");
});

test("with nothing priced live, the effective total is the stored value and it has no change", () => {
  const why = "no position in the portfolio is priced live, so there is no previous close to measure from";
  assert.deepEqual(effectiveTotal([], [800, 500], "day"), {
    points: [], value: 1300, previous: { withheld: why }, change: { withheld: why },
  });
});

test("live positions with no common instant withhold the effective value, as they do the market value", () => {
  const coins = live().holdings;
  const untraded = { ...coins[0]!, key: "late", points: [], previous: undefined };
  const out = effectiveTotal([...coins, untraded], [500], "day");
  assert.deepEqual(out.points, []);
  assert.deepEqual(out.value, { withheld: "no instant has a price for every position that is priced live" });
  assert.ok(typeof out.previous === "object" && /previous close/.test(out.previous.withheld));
  assert.ok("withheld" in out.change);
});

test("beyond a day, a position not priced live leaves the start of the range unknown", () => {
  const priced = [stock([[30, 100], [60, 120]])];
  const why = "some positions are not priced live, and their value at the start of this range is not known";
  for (const range of ["week", "month", "year"] as const) {
    /* A stored value of zero is still a position: presence decides, not the sum. */
    for (const stored of [1000, 0]) {
      assert.deepEqual(effectiveTotal(priced, [stored], range), {
        points: [], value: 120 + stored, previous: { withheld: why }, change: { withheld: why },
      });
    }
    const whole = effectiveTotal(priced, [], range);
    assert.deepEqual([whole.points.length, whole.value, whole.previous], [2, 120, 90]);
    assert.ok("amount" in whole.change);
  }
});
