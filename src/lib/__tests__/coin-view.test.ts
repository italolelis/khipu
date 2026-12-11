import assert from "node:assert/strict";
import { test } from "node:test";
import { coinRows, coinTotals, holdingLine, noLineReason, rangeBars, type CoinPosition } from "../coin-view";
import { emptySeries, readLine, type LiveCoin } from "../prices/kraken-live";

/* ---------------------------------------------------------------------------
   One row per coin: what is held, what it cost, what it is worth now — and
   which price "now" means.

   The withholding is the part worth testing, because each way it goes wrong is
   a believable figure: a total that is part market value and part cost, a gain
   against a cost base of nothing, a stale value in a column that looks live.
--------------------------------------------------------------------------- */

/* A position whose cost is known: the basis defaults to the value, as a cost does. The
   tests that want an underived basis say `costBasis: null` on purpose. */
const pos = (over: Partial<CoinPosition> & { securityId: string | null; name: string }): CoinPosition =>
  ({ shares: 1, value: 100, costBasis: over.value ?? 100, marketValue: 120, priced: true, ...over });

const live = (pair: string, open: number, close: number): Record<string, LiveCoin> => ({
  [pair]: {
    coin: pair.split("/")[0]!, pair,
    series: { ...emptySeries(), "day": [{ t: "2026-10-03T10:00:00.000Z", open, close, through: "2026-10-03T10:07:00.000Z" }] },
    seeded: { "day": true },
  },
});

test("one coin at two custody accounts is ONE row with the whole quantity and cost", () => {
  /* The old table listed BTC twice, which read as two coins. */
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 0.5, value: 1000, marketValue: 1100 }),
    pos({ securityId: "coin:BTC", name: "BTC", shares: 0.25, value: 800, marketValue: 550 }),
  ], {}, "EUR");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.quantity, 0.75);
  assert.equal(rows[0]!.cost, 1800);
  assert.equal(rows[0]!.avgCost, 2400);
});

test("a live price values the holding live, and the gain is against what was paid", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", shares: 2, value: 100 })], live("BTC/EUR", 60, 70), "EUR");
  assert.deepEqual(r!.value, { amount: 140, basis: "live" });
  assert.equal(r!.gain?.amount, 40);
  assert.equal(r!.gain?.basis, "live");
  assert.equal(r!.live?.last, 70);
  assert.ok(r!.live?.day, "a seeded day carries its line and change");
});

test("without a live price the SYNCED value is used, and says so", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", marketValue: 120 })], {}, "EUR");
  assert.deepEqual(r!.value, { amount: 120, basis: "synced" });
  assert.equal(r!.gain?.basis, "synced");
});

test("an unpriced position has NO value — never its cost passed off as one", () => {
  /* `effective` falls back to cost for an unpriced holding, which is right for
     the portfolio's weight and wrong for a column headed "worth now". */
  const [r] = coinRows([pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null })], {}, "EUR");
  assert.equal(r!.value, undefined);
  assert.equal(r!.gain, undefined);
});

test("a group with one unpriced position has no synced value, rather than half of one", () => {
  const [r] = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", marketValue: 120 }),
    pos({ securityId: "coin:BTC", name: "BTC", priced: false, marketValue: null }),
  ], {}, "EUR");
  assert.equal(r!.value, undefined);
});

test("no gain against a cost base of nothing", () => {
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC", value: 0 })], live("BTC/EUR", 1, 1), "EUR");
  assert.ok(r!.value);
  assert.equal(r!.gain, undefined);
});

test("an ETP with Bitcoin in its name has no live pair, and keeps its synced value", () => {
  const [r] = coinRows([pos({ securityId: "DE000A27Z304", name: "Bitcoin ETP" })], live("BTC/EUR", 1, 2), "EUR");
  assert.equal(r!.pair, null);
  assert.equal(r!.value?.basis, "synced");
});

test("rows are largest first; a row with no value goes last", () => {
  const rows = coinRows([
    pos({ securityId: "coin:SOL", name: "SOL", marketValue: 50 }),
    pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null }),
    pos({ securityId: "coin:BTC", name: "BTC", marketValue: 900 }),
  ], {}, "EUR");
  assert.deepEqual(rows.map((r) => r.name), ["BTC", "SOL", "XYZ"]);
});

test("the total is WITHHELD while any coin has no price, and names how many", () => {
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC" }),
    pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null, symbol: "XYZUSDT" }),
  ], {}, "EUR");
  const t = coinTotals(rows);
  assert.equal(t.value, undefined);
  assert.equal(t.gain, undefined);
  assert.equal(t.withheld, "1 coin has no price yet");
  assert.equal(t.cost, 200, "what was paid is known whatever the prices");
});

test("a total that is partly live says MIXED, not live", () => {
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 1, value: 50 }),
    pos({ securityId: "coin:SOL", name: "SOL", marketValue: 30, value: 20 }),
  ], live("BTC/EUR", 60, 70), "EUR");
  const t = coinTotals(rows);
  assert.deepEqual(t.value, { amount: 100, basis: "mixed" });
  assert.equal(t.gain?.amount, 30);
});

/* ---------------------------------------------------------------------------
   The whole holding as one line: every coin's quantity at its price, summed,
   at each moment. Each point has to be a figure the app could defend on its
   own — so a coin with no live price is left out AND named, and its cost
   leaves the comparison with it.
--------------------------------------------------------------------------- */

const series24 = (pair: string, bars: Array<[string, number, number]>): Record<string, LiveCoin> => ({
  [pair]: {
    coin: pair.split("/")[0]!, pair,
    series: { ...emptySeries(), "day": bars.map(([hhmm, open, close]) =>
      ({ t: `2026-10-03T${hhmm}:00.000Z`, open, close, through: `2026-10-03T${hhmm}:00.000Z` })) },
    seeded: { "day": true },
  },
});

test("the holding's line is each coin's quantity at its price, summed per bar", () => {
  const state = {
    ...series24("BTC/EUR", [["10:00", 100, 110], ["10:15", 110, 120]]),
    ...series24("ETH/EUR", [["10:00", 10, 11], ["10:15", 11, 12]]),
  };
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 2, value: 150 }),
    pos({ securityId: "coin:ETH", name: "ETH", shares: 10, value: 50 }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "day");
  assert.deepEqual(h.bars.map((b) => [b.open, b.close]), [[300, 330], [330, 360]]);
  assert.equal(h.cost, 200);
  assert.deepEqual(h.excluded, []);
});

test("a coin with no trade in a bar carries its last price forward, and the line starts when all are priced", () => {
  /* An illiquid coin can go a quarter-hour without a trade, and the feed has
     no bar for it then. Its price did not become zero — it stayed where it was.
     Before its FIRST bar there is no price at all, so the line cannot start. */
  const state = {
    ...series24("BTC/EUR", [["10:00", 100, 100], ["10:15", 100, 110], ["10:30", 110, 120]]),
    ...series24("ETH/EUR", [["10:15", 10, 10]]),
  };
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 1 }),
    pos({ securityId: "coin:ETH", name: "ETH", shares: 1 }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "day");
  assert.deepEqual(h.bars.map((b) => [b.t.slice(11, 16), b.close]), [["10:15", 120], ["10:30", 130]]);
  assert.equal(h.bars[1]!.open, 120, "ETH's open in a bar it did not trade is its carried price");
});

test("a coin with no live price is left out of the line AND its cost leaves the comparison", () => {
  /* Comparing three coins' live value against four coins' cost reads as a
     loss the size of the fourth coin. */
  const state = series24("BTC/EUR", [["10:00", 100, 110]]);
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 1, value: 90 }),
    pos({ securityId: "DE000A27Z304", name: "Bitcoin ETP", value: 500 }),
    pos({ securityId: "coin:XYZ", name: "XYZ", value: 40 }),
  ], { ...state, ...{ "XYZ/EUR": { coin: "XYZ", pair: "XYZ/EUR", series: emptySeries(), refused: "no live market in this currency" } } }, "EUR");
  const h = holdingLine(rows, state, "day");
  assert.deepEqual(h.bars.map((b) => b.close), [110]);
  assert.equal(h.cost, 90);
  assert.deepEqual(h.excluded.sort(), ["Bitcoin ETP", "XYZ"]);
});

test("a coin still WAITING for its first price holds the line back rather than being dropped from it", () => {
  /* Dropping it would draw a line that jumps when it arrives — a fall or a
     rise that no market made. Until every live coin has spoken, there is no line. */
  const state = {
    ...series24("BTC/EUR", [["10:00", 100, 110]]),
    "ETH/EUR": { coin: "ETH", pair: "ETH/EUR", series: emptySeries() },
  };
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC" }),
    pos({ securityId: "coin:ETH", name: "ETH" }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "day");
  assert.deepEqual(h.bars, []);
  assert.deepEqual(h.waiting, ["ETH"]);
});

test("a coin whose seed came back EMPTY has no trades in the range, and is left out rather than waited for", () => {
  /* An illiquid coin can go a long while without a trade. Waiting for it would
     hold the line back for ever; it is named as excluded instead. */
  const state = {
    ...series24("BTC/EUR", [["10:00", 100, 110]]),
    "XYZ/EUR": { coin: "XYZ", pair: "XYZ/EUR", series: emptySeries(), seeded: { "day": true as const } },
  };
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC" }),
    pos({ securityId: "coin:XYZ", name: "XYZ" }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "day");
  assert.deepEqual(h.bars.map((b) => b.close), [110]);
  assert.deepEqual(h.excluded, ["XYZ"]);
  assert.deepEqual(h.waiting, []);
});

test("a coin whose DAY has not been seeded has a price but no day change or line", () => {
  /* Minutes folded off the socket since the page opened are real prices, and
     a real price is shown. They are not a day, and a column headed with the
     day's label over them would name a span the figure was not measured over. */
  const state = { "BTC/EUR": { coin: "BTC", pair: "BTC/EUR", series: { ...emptySeries(),
    "day": [{ t: "2026-10-03T10:00:00.000Z", open: 100, close: 101, through: "2026-10-03T10:03:00.000Z" }] } } };
  const [r] = coinRows([pos({ securityId: "coin:BTC", name: "BTC" })], state, "EUR");
  assert.equal(r!.live?.last, 101);
  assert.equal(r!.live?.day, undefined);
  assert.equal(r!.value?.basis, "live");
});

test("a coin is in the summed line only once its range has been answered", () => {
  /* Socket-only bars start the line at the minute the page opened, under a
     range label that says a week. */
  const state = { "BTC/EUR": { coin: "BTC", pair: "BTC/EUR", series: { ...emptySeries(),
    "day": [{ t: "2026-10-03T10:00:00.000Z", open: 100, close: 101, through: "2026-10-03T10:03:00.000Z" }] } } };
  const rows = coinRows([pos({ securityId: "coin:BTC", name: "BTC" })], state, "EUR");
  assert.deepEqual(holdingLine(rows, state, "day").waiting, ["BTC"]);
});

/* ---------------------------------------------------------------------------
   The same line over every shared range. Month and Year are seeded from 4-hour
   and daily bars, and a Year seed is the one most likely to fail, so a coin
   whose seed gave up must be named rather than collapse the line to the
   minutes since the page opened.
--------------------------------------------------------------------------- */

const SPANS = [
  { range: "day", step: 15 * 60_000, count: 96 },
  { range: "week", step: 3_600_000, count: 168 },
  { range: "month", step: 4 * 3_600_000, count: 180 },
  { range: "year", step: 86_400_000, count: 365 },
] as const;
type Span = (typeof SPANS)[number];

const END = Date.UTC(2026, 9, 3, 0, 0);
const grid = (s: Span, count = s.count) =>
  Array.from({ length: count }, (_, i) => END - (count - 1 - i) * s.step);
const barAt = (ms: number, close: number) =>
  ({ t: new Date(ms).toISOString(), open: close - 1, close, through: new Date(ms).toISOString() });

const feedOf = (
  pair: string, s: Span, bars: ReturnType<typeof barAt>[], over: Partial<LiveCoin> = {},
): Record<string, LiveCoin> => ({
  [pair]: { coin: pair.split("/")[0]!, pair, series: { ...emptySeries(), [s.range]: bars }, seeded: { [s.range]: true }, ...over },
});

for (const s of SPANS) {
  test(`${s.range}: a coin whose seed gave up is named, and the line keeps the other coin's whole span`, () => {
    /* Its only bar is the one the socket folded today. Read as the range it
       would pull the line's start to the minute the page opened. */
    const full = grid(s).map((ms) => barAt(ms, 100));
    const state = {
      ...feedOf("AAA/EUR", s, full),
      ...feedOf("BBB/EUR", s, [barAt(END + s.step, 50)], { gaveUp: { [s.range]: true } }),
    };
    const rows = coinRows([
      pos({ securityId: "coin:AAA", name: "AAA", value: 100 }),
      pos({ securityId: "coin:BBB", name: "BBB", value: 40 }),
    ], state, "EUR");
    const h = holdingLine(rows, state, s.range);
    assert.deepEqual(h.excluded, ["BBB"]);
    assert.deepEqual(h.waiting, []);
    assert.equal(h.bars[0]!.t, full[0]!.t);
    assert.equal(h.bars.length, s.count);
    assert.equal(h.cost, 100, "the gave-up coin's cost leaves the comparison");
  });

  test(`${s.range}: the line, what was paid and a carried price hold over the span`, () => {
    const dates = grid(s);
    const gap = Math.floor(s.count / 2);
    const state = {
      ...feedOf("AAA/EUR", s, dates.map((ms, i) => barAt(ms, 100 + i))),
      ...feedOf("CCC/EUR", s, dates.filter((_, i) => i !== gap).map((ms) => barAt(ms, 10))),
    };
    const rows = coinRows([
      pos({ securityId: "coin:AAA", name: "AAA", shares: 1, value: 90 }),
      pos({ securityId: "coin:CCC", name: "CCC", shares: 2, value: 15 }),
    ], state, "EUR");
    const h = holdingLine(rows, state, s.range);
    assert.equal(h.bars.length, s.count);
    assert.equal(h.cost, 105);
    assert.equal(h.bars[gap]!.close, 100 + gap + 2 * 10, "CCC did not trade at the gap and carries its last price");
    assert.deepEqual(h.excluded, []);
  });
}

test("year: a coin listed under a year ago reports its real first bar as 'since'", () => {
  const year = SPANS[3];
  const dates = grid(year);
  const listed = dates.slice(325);
  const state = {
    ...feedOf("AAA/EUR", year, dates.map((ms) => barAt(ms, 100))),
    ...feedOf("NEW/EUR", year, listed.map((ms) => barAt(ms, 5))),
  };
  const rows = coinRows([
    pos({ securityId: "coin:AAA", name: "AAA", value: 100 }),
    pos({ securityId: "coin:NEW", name: "NEW", value: 5 }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "year");
  assert.equal(h.bars.length, 40, "the line starts where every included coin has a price");
  assert.equal(readLine(h.bars)!.since, new Date(listed[0]!).toISOString());
  assert.equal(h.cost, 105);
  assert.deepEqual(h.excluded, []);
});

test("month: an unanswered coin waits even when the socket has folded bars into it", () => {
  const month = SPANS[2];
  const state = {
    ...feedOf("AAA/EUR", month, grid(month).map((ms) => barAt(ms, 100))),
    ...feedOf("BBB/EUR", month, [barAt(END, 50)], { seeded: undefined }),
  };
  const rows = coinRows([
    pos({ securityId: "coin:AAA", name: "AAA" }),
    pos({ securityId: "coin:BBB", name: "BBB" }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "month");
  assert.deepEqual(h.waiting, ["BBB"]);
  assert.deepEqual(h.bars, []);
});

test("year: an answered coin with no bars is excluded and named, not waited for", () => {
  const year = SPANS[3];
  const state = {
    ...feedOf("AAA/EUR", year, grid(year).map((ms) => barAt(ms, 100))),
    ...feedOf("BBB/EUR", year, []),
  };
  const rows = coinRows([
    pos({ securityId: "coin:AAA", name: "AAA" }),
    pos({ securityId: "coin:BBB", name: "BBB" }),
  ], state, "EUR");
  const h = holdingLine(rows, state, "year");
  assert.deepEqual(h.excluded, ["BBB"]);
  assert.deepEqual(h.waiting, []);
  assert.equal(h.bars.length, 365);
});

test("year: every coin gave up, so the reason names them instead of waiting", () => {
  const year = SPANS[3];
  const folded = [barAt(END, 50)];
  const state = {
    ...feedOf("AAA/EUR", year, folded, { gaveUp: { year: true } }),
    ...feedOf("BBB/EUR", year, folded, { gaveUp: { year: true } }),
  };
  const rows = coinRows([
    pos({ securityId: "coin:AAA", name: "AAA" }),
    pos({ securityId: "coin:BBB", name: "BBB" }),
  ], state, "EUR");
  const whole = holdingLine(rows, state, "year");
  assert.deepEqual(whole.bars, []);
  assert.deepEqual(whole.unloaded, ["AAA", "BBB"]);
  const why = noLineReason("year", { whole });
  assert.match(why!, /AAA and BBB/);
  assert.match(why!, /the year/);
  assert.ok(!/waiting/i.test(why!));
});

test("year: every answered coin had no bars, so the reason names them", () => {
  const year = SPANS[3];
  const state = { ...feedOf("AAA/EUR", year, []), ...feedOf("BBB/EUR", year, []) };
  const rows = coinRows([
    pos({ securityId: "coin:AAA", name: "AAA" }),
    pos({ securityId: "coin:BBB", name: "BBB" }),
  ], state, "EUR");
  assert.match(noLineReason("year", { whole: holdingLine(rows, state, "year") })!, /AAA and BBB/);
});

test("year: a drawn line, a waiting coin, or no coin at all leaves the reason to the feed's status", () => {
  const year = SPANS[3];
  const rowsOf = (state: Record<string, LiveCoin>) => coinRows([
    pos({ securityId: "coin:AAA", name: "AAA" }),
    pos({ securityId: "coin:BBB", name: "BBB" }),
  ], state, "EUR");
  const drawn = {
    ...feedOf("AAA/EUR", year, grid(year).map((ms) => barAt(ms, 100))),
    ...feedOf("BBB/EUR", year, [], { gaveUp: { year: true } }),
  };
  assert.equal(noLineReason("year", { whole: holdingLine(rowsOf(drawn), drawn, "year") }), undefined, "a line is drawn");

  const waiting = {
    ...feedOf("AAA/EUR", year, [], { gaveUp: { year: true } }),
    ...feedOf("BBB/EUR", year, [], { seeded: undefined }),
  };
  assert.equal(noLineReason("year", { whole: holdingLine(rowsOf(waiting), waiting, "year") }), undefined, "a waiting coin comes first");

  const none = {};
  assert.equal(noLineReason("year", { whole: holdingLine(rowsOf(none), none, "year") }), undefined, "no feed yet is the status's to say");
});

test("single coin: a range that gave up says so and how to retry; others stay with the status", () => {
  const month = SPANS[2];
  const gave = feedOf("AAA/EUR", month, [barAt(END, 50)], { gaveUp: { month: true } })["AAA/EUR"]!;
  const why = noLineReason("month", { whole: null, coin: { name: "AAA", live: gave } });
  assert.match(why!, /AAA's Month range could not be loaded/);
  assert.match(why!, /again/);
  assert.equal(noLineReason("week", { whole: null, coin: { name: "AAA", live: gave } }), undefined, "only the range that gave up");
  assert.equal(noLineReason("month", { whole: null, coin: { name: "AAA" } }), undefined);
});

test("a gave-up range has no bars to draw, whatever the socket folded into it", () => {
  const month = SPANS[2];
  const folded = [barAt(END, 50)];
  const gave = feedOf("AAA/EUR", month, folded, { gaveUp: { month: true } })["AAA/EUR"]!;
  const fine = feedOf("AAA/EUR", month, folded)["AAA/EUR"]!;
  assert.deepEqual(rangeBars(gave, "month"), []);
  assert.deepEqual(rangeBars(fine, "month"), folded);
  assert.deepEqual(rangeBars(undefined, "month"), []);
});

test("coinRows: a day seed that gave up draws no sparkline or change", () => {
  const state = feedOf("AAA/EUR", SPANS[0], [barAt(END, 50)], { gaveUp: { day: true } });
  const [row] = coinRows([pos({ securityId: "coin:AAA", name: "AAA" })], state, "EUR");
  assert.equal(row!.live?.day, undefined);
});

test("a coin with no symbol is named as having none, and a coin still waiting for its price is not", () => {
  const waiting = coinRows([pos({ securityId: "coin:XYZ", name: "XYZ", priced: false, marketValue: null, symbol: "XYZUSDT" })], {}, "EUR");
  assert.equal(coinTotals(waiting).withheld, "1 coin has no price yet");

  const unlisted = coinRows([pos({ securityId: "coin:ABC", name: "ABC", priced: false, marketValue: null, symbol: null })], {}, "EUR");
  const t = coinTotals(unlisted);
  assert.equal(t.withheld, "1 coin has no symbol to price from");
  assert.doesNotMatch(t.withheld!, /no price yet/);
});

test("a provider-priced coin worth under a cent is priced, not missing", () => {
  const rows = coinRows([pos({ securityId: "coin:DUST", name: "DUST", shares: 3, value: 0.004, marketValue: 0.001, priced: true })], {}, "EUR");
  const t = coinTotals(rows);
  assert.equal(t.withheld, undefined);
  assert.deepEqual(t.value, { amount: 0.001, basis: "synced" });
});

test("a coin whose cost basis was never derived has no gain, and its cost is not derivable", () => {
  const rows = coinRows([pos({ securityId: "coin:BTC", name: "BTC", shares: 1, value: 100, costBasis: null, assetClass: "crypto", marketValue: 120, priced: true })], {}, "EUR");
  assert.equal(rows[0]!.costUnknown, true);
  assert.equal(rows[0]!.gain, undefined);
  assert.equal(coinTotals(rows).gain, undefined);
});

test("coin totals do not count a carried value as what was paid, and name the coins left out", () => {
  const rows = coinRows([
    pos({ securityId: "coin:BTC", name: "BTC", shares: 1, value: 100, costBasis: 100 }),
    pos({ securityId: "coin:ETH", name: "ETH", shares: 1, value: 100, costBasis: null, assetClass: "crypto", marketValue: 180 }),
  ], {}, "EUR");
  const t = coinTotals(rows);
  assert.equal(t.cost, 100, "the carried value of the underived coin was summed as a cost");
  assert.deepEqual(t.costExcludes, ["ETH"]);
  assert.equal(t.gain, undefined);
});

test("a coin whose cost was never derived has no average cost to draw, and no cost on the line", () => {
  const state = live("ETH/EUR", 150, 180);
  const rows = coinRows([
    pos({ securityId: "coin:ETH", name: "ETH", shares: 1, value: 100, costBasis: null, assetClass: "crypto" }),
  ], state, "EUR");
  assert.equal(rows[0]!.avgCost, undefined);
  const h = holdingLine(rows, state, "day");
  assert.equal(h.cost, 0, "the line was given a carried value as what you paid");
});

test("a coin held at two custodians, one at a known cost, keeps the known cost in the total", () => {
  /* AXX: 100 paid at one custodian, the other's units have no derivable cost. BYY cost 30. */
  const rows = coinRows([
    pos({ securityId: "coin:AXX", name: "AXX", shares: 1, value: 100, costBasis: 100, assetClass: "crypto", marketValue: 120 }),
    pos({ securityId: "coin:AXX", name: "AXX", shares: 1, value: 90, costBasis: null, assetClass: "crypto", marketValue: 125 }),
    pos({ securityId: "coin:BYY", name: "BYY", shares: 1, value: 30, costBasis: 30, assetClass: "crypto", marketValue: 50 }),
  ], {}, "EUR");
  const axx = rows.find((r) => r.name === "AXX")!;
  assert.equal(axx.costUnknown, true);
  assert.equal(axx.hasKnownCost, true);
  assert.equal(axx.knownCost, 100);
  assert.equal(axx.gain, undefined, "no gain against a cost only partly known");
  assert.equal(axx.avgCost, undefined);
  const t = coinTotals(rows);
  assert.equal(t.cost, 130, "the known 100 of AXX plus the 30 of BYY");
  assert.deepEqual(t.costExcludes, ["AXX"]);
  assert.equal(t.gain, undefined);
});
