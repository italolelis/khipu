import assert from "node:assert/strict";
import { test } from "node:test";
import {
  basisNote, coinLine, coinRows, coinTotals, feedState, holdingLine, noLineReason, readChange, readAt, type CoinPosition,
} from "../coin-view";
import type { LiveAnswer, LivePosition } from "../prices/yahoo-live";
import type { RangeKey } from "../time-range";

/* ---------------------------------------------------------------------------
   One row per coin: what is held, what it cost, what it is worth now — read
   off the Server's live answer, and which price "now" means.

   The withholding is the part worth testing, because each way it goes wrong is
   a believable figure: a total that is part market value and part cost, a gain
   against a cost base of nothing, a stale value in a column that looks live.
--------------------------------------------------------------------------- */

const pos = (over: Partial<CoinPosition> & { securityId: string | null; name: string }): CoinPosition =>
  ({ shares: 1, value: 100, costBasis: null, marketValue: 120, priced: true, ...over });

const at = (hhmm: string) => `2026-10-03T${hhmm}:00.000Z`;

/** A coin as the Server prices it: each point is [time, price], `previous` the range's first open. */
const item = (key: string, quantity: number, points: Array<[string, number]>, previous?: number): LivePosition => ({
  coin: true, key, name: key.slice(5), symbol: `${key.slice(5)}/EUR`, currency: "EUR", quantity, cost: 0,
  points: points.map(([t, price]) => ({ t: at(t), price, value: quantity * price })),
  previous: previous === undefined ? undefined : { price: previous, value: quantity * previous },
});

const answer = (
  holdings: LivePosition[], excluded: LiveAnswer["excluded"] = [], range: RangeKey = "day",
): LiveAnswer => ({
  range, reporting: "EUR", fetchedAt: at("12:00"), holdings, excluded, coins: holdings.length,
  total: { points: [] },
});

test("one coin at two custody accounts is ONE row with the whole quantity and cost", () => {
  /* The old table listed BTC twice, which read as two coins. */
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 0.5, value: 1000, marketValue: 1100 }),
    pos({ securityId: "coin:BTC", name: "BTC", shares: 0.25, value: 800, marketValue: 550 }),
  ], null);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.quantity, rows[0]!.cost, rows[0]!.avgCost], [0.75, 1800, 2400]);
});

test("a live price values the holding live, with the day's change from where the day began", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", shares: 2, value: 100 })],
    answer([item("coin:BTC", 2, [["11:00", 65], ["11:07", 70]], 56)]));
  assert.deepEqual(r!.value, { amount: 140, basis: "live" });
  assert.deepEqual([r!.gain?.amount, r!.gain?.basis], [40, "live"]);
  assert.deepEqual([r!.live?.last, r!.live?.at, r!.live?.change], [70, at("11:07"), 25]);
  assert.equal(r!.live?.points.length, 2);
  assert.equal(r!.excluded, undefined);
});

test("an answer for another range is not the day's: nothing is read from it", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC" })],
    answer([item("coin:BTC", 1, [["11:00", 70]], 60)], [], "week"));
  assert.equal(r!.live, null);
  assert.equal(r!.value?.basis, "synced");
});

test("a coin the Server left out shows its SYNCED value, marked, and carries the Server's reason", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", marketValue: 120 })],
    answer([], [{ key: "coin:BTC", name: "BTC", reason: "no live market in EUR" }]));
  assert.deepEqual(r!.value, { amount: 120, basis: "synced" });
  assert.equal(r!.gain?.basis, "synced");
  assert.equal(r!.excluded, "no live market in EUR");
});

test("an unpriced position has NO value — never its cost passed off as one", () => {
  const [r] = coinRows([pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null })], null);
  assert.equal(r!.value, undefined);
  assert.equal(r!.gain, undefined);
});

test("a group with one unpriced position has no synced value, rather than half of one", () => {
  const [r] = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", marketValue: 120 }),
    pos({ securityId: "coin:BTC", name: "BTC", priced: false, marketValue: null }),
  ], null);
  assert.equal(r!.value, undefined);
});

test("no gain against a cost base of nothing", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", value: 0 })],
    answer([item("coin:BTC", 1, [["11:00", 1]], 1)]));
  assert.ok(r!.value);
  assert.equal(r!.gain, undefined);
});

test("an ETP with Bitcoin in its name is no coin: its own security price is not read", () => {
  const etp = { ...item("coin:BTC", 1, [["11:00", 2]], 1), coin: undefined, key: "DE000A27Z304" };
  const [r] = coinRows([pos({ securityId: "DE000A27Z304", name: "Bitcoin ETP" })], answer([etp]));
  assert.equal(r!.ticker, null);
  assert.equal(r!.value?.basis, "synced");
});

test("rows are largest first; a row with no value goes last", () => {
  const rows = coinRows([
    pos({ securityId: "coin:SOL", name: "SOL", marketValue: 50 }),
    pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null }),
    pos({ securityId: "coin:BTC", name: "BTC", marketValue: 900 }),
  ], null);
  assert.deepEqual(rows.map((r) => r.name), ["BTC", "SOL", "XYZ"]);
});

test("the total is WITHHELD while any coin has no price, and names how many", () => {
  const t = coinTotals(coinRows([
    pos({ securityId: "coin:BTC", name: "BTC" }),
    pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null }),
  ], null));
  assert.equal(t.value, undefined);
  assert.equal(t.gain, undefined);
  assert.equal(t.withheld, "1 coin has no price yet");
  assert.equal(t.cost, 200, "what was paid is known whatever the prices");
});

test("a total that is partly live says MIXED, not live", () => {
  const t = coinTotals(coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", value: 50 }),
    pos({ securityId: "coin:SOL", name: "SOL", marketValue: 30, value: 20 }),
  ], answer([item("coin:BTC", 1, [["11:00", 70]], 60)])));
  assert.deepEqual(t.value, { amount: 100, basis: "mixed" });
  assert.equal(t.gain?.amount, 30);
});

/* ---------------------------------------------------------------------------
   The lines: the whole holding summed, or one coin's price.
--------------------------------------------------------------------------- */

const two = () => answer([
  item("coin:BTC", 2, [["10:15", 110], ["10:30", 120]], 100),
  item("coin:ETH", 10, [["10:30", 12]], 10),
]);
const held = () => coinRows([
  pos({ securityId: "coin:BTC", name: "BTC", shares: 2, value: 150 }),
  pos({ securityId: "coin:ETH", name: "ETH", shares: 10, value: 50 }),
  pos({ securityId: "coin:XYZ", name: "XYZ", value: 40 }),
], null);

test("the holding's line sums the coins on it, from the first instant all have a price", () => {
  const whole = holdingLine(held(), { ...two(), excluded: [{ key: "coin:XYZ", name: "XYZ", reason: "no live market in EUR" }] }, "day");
  assert.deepEqual(whole.points, [{ t: at("10:30"), value: 360 }]);
  assert.equal(whole.previous, 300, "where each coin's range began");
  assert.equal(whole.cost, 200, "the cost of the coins on the line, not of XYZ");
  assert.deepEqual(whole.excluded, [{ name: "XYZ", reason: "no live market in EUR" }]);
});

test("one coin's line is its PRICE, against its average cost", () => {
  const btc = held().find((r) => r.name === "BTC")!;
  const line = coinLine(btc, two(), "day");
  assert.deepEqual(line.points, [{ t: at("10:15"), value: 110 }, { t: at("10:30"), value: 120 }]);
  assert.equal(line.previous, 100);
  assert.equal(line.cost, 75);
});

test("the change is measured from where the range began, and withheld without that", () => {
  const points = [{ t: at("10:15"), value: 99 }, { t: at("10:30"), value: 110 }];
  assert.deepEqual(readChange(points, 100), { last: 110, at: at("10:30"), change: 10.000000000000009 });
  assert.equal(readChange(points, undefined)!.change, undefined);
  assert.equal(readChange([], 100), null);
});

test("an answer for another range draws nothing, and the reason is that this one is awaited", () => {
  const whole = holdingLine(held(), two(), "week");
  assert.deepEqual(whole.points, []);
  assert.equal(noLineReason("week", whole, two(), null), "waiting for the week");
  assert.equal(noLineReason("week", whole, two(), "x"), "the price feed is unavailable");
});

test("with no coin priced the reason is the Server's, with the coins named", () => {
  const none = answer([], ["BTC", "ETH", "XYZ"].map((n) => ({ key: `coin:${n}`, name: n, reason: "the price feed did not answer" })));
  assert.equal(noLineReason("day", holdingLine(held(), none, "day"), none, null),
    "BTC, ETH and XYZ: the price feed did not answer");
  const mixed = answer([], [{ key: "coin:BTC", name: "BTC", reason: "no quantity recorded" }]);
  assert.equal(noLineReason("day", holdingLine(held(), mixed, "day"), mixed, null), "BTC, ETH and XYZ have no live price");
  assert.equal(noLineReason("day", holdingLine(held(), two(), "day"), two(), null), undefined, "a line is drawn");
});

test("the latest price's time is the newest read among the rows", () => {
  assert.equal(readAt(coinRows([pos({ securityId: "coin:BTC", name: "BTC" })], two())), at("10:30"));
  assert.equal(readAt(coinRows([pos({ securityId: "coin:BTC", name: "BTC" })], null)), undefined);
});

test("a coin valued by hand says so, not that it is the last sync's", () => {
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", marketValueSource: "manual" }),
    pos({ securityId: "coin:SOL", name: "SOL", marketValueSource: "provider" }),
  ], null);
  assert.deepEqual(rows.map((r) => r.value!.basis).sort(), ["manual", "synced"]);
  assert.equal(coinTotals(rows).value!.basis, "mixed");
  assert.equal(basisNote(rows.filter((r) => r.name === "BTC")), "valued by hand");
  assert.equal(basisNote(rows.filter((r) => r.name === "SOL")), "at last sync");
  assert.equal(basisNote(rows), "partly at last sync, partly valued by hand");
});

test("live beside by-hand is partly by hand, and two accounts of one coin can be part each", () => {
  const live = answer([item("coin:ETH", 1, [["11:00", 70]], 60)]);
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", marketValueSource: "manual" }),
    pos({ securityId: "coin:ETH", name: "ETH" }),
  ], live);
  assert.equal(basisNote(rows), "partly valued by hand");
  assert.equal(basisNote(rows.filter((r) => r.name === "ETH")), undefined);
  const [split] = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", marketValueSource: "manual" }),
    pos({ securityId: "coin:BTC", name: "BTC" }),
  ], null);
  assert.equal(split!.value!.basis, "mixed");
  assert.equal(basisNote([split!]), "partly at last sync, partly valued by hand");
});

test("a coin with no recorded cost is left out of the gain, named, and still in the value", () => {
  const live = answer([item("coin:BTC", 1, [["11:00", 70]], 60), item("coin:ETH", 1, [["11:00", 500]], 400)]);
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", value: 50 }),
    pos({ securityId: "coin:ETH", name: "ETH", value: 10 }),
    pos({ securityId: "coin:ETH", name: "ETH", value: 0 }),
  ], live);
  const eth = rows.find((r) => r.name === "ETH")!;
  assert.deepEqual([eth.costUnknown, eth.gain, eth.avgCost], [true, undefined, undefined]);
  const t = coinTotals(rows);
  assert.equal(t.value!.amount, 1070);
  assert.equal(t.cost, 50);
  assert.deepEqual([t.gain?.amount, t.gain?.pct, t.gainExcludes], [20, (70 / 50 - 1) * 100, ["ETH"]]);
  assert.equal(holdingLine(rows, live, "day").cost, 0, "no marker: the line holds a coin of unknown cost");
  assert.equal(coinLine(eth, live, "day").cost, 0);
});

test("a failed poll is an error even with an earlier answer held", () => {
  const held = answer([item("coin:BTC", 1, [["11:00", 70]], 60)]);
  const rows = coinRows([pos({ securityId: "coin:BTC", name: "BTC" })], held);
  assert.equal(feedState(rows, held, "no"), "error");
  assert.equal(feedState(rows, held, null), "checked");
});
