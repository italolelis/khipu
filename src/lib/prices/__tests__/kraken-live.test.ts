import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEvent, applySeed, barsFromRest, coinOf, emptySeries, foldTick, krakenPair, RANGES,
  readLine, readMessage, seedUrl, subscribeMessage, withPairs, type LiveBar, type LiveCoin, type Tick,
} from "../kraken-live";
import { RANGE_KEYS, type RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   Reading the live market, apart from the socket.

   The payloads below are CAPTURED, not invented — taken from
   `wss://ws.kraken.com/v2` and `/0/public/OHLC` on 2026-10-04 and trimmed. The
   socket is the part that changes; the reading of what it sends is the part
   that has to be right, and every way it goes wrong is a believable line.
--------------------------------------------------------------------------- */

/* What a reader is told about a pair with no live market. It names the
   condition and NOT the venue: which feed the app reads is the operator's
   business, and the reason is just as actionable without it. */
const NO_MARKET = "no live market in this currency";

const at = (hhmm: string) => `2026-10-03T${hhmm}:00.000Z`;
const tick = (hhmm: string, open: number, close: number): Tick => ({ t: at(hhmm), open, close });
const bar = (hhmm: string, open: number, close: number, through = hhmm): LiveBar =>
  ({ t: at(hhmm), open, close, through: at(through) });
const coin = (series: Partial<LiveCoin["series"]> = {}, refused?: string): LiveCoin =>
  ({ coin: "BTC", pair: "BTC/EUR", series: { ...emptySeries(), ...series }, refused });

test("the REST row is positional, and the CLOSE is index 4, not index 1", () => {
  /* `[time, open, high, low, close, vwap, volume, count]`. The open and the
     close are both plausible prices for the bar, so reading the wrong one is a
     line a bar behind itself that nothing on screen betrays. */
  const r = barsFromRest({
    error: [],
    result: {
      "BTC/EUR": [[1790417700, "73860.9", "73911.0", "73855.5", "73881.5", "73887.0", "0.80", 80]],
      last: 1790417700,
    },
  }, "day");
  assert.ok("bars" in r);
  assert.equal(r.bars[0]!.open, 73860.9);
  assert.equal(r.bars[0]!.close, 73881.5);
});

test("a seeded bar has seen its last minute, except the one being formed", () => {
  /* The forming bar is marked as having seen only its first minute, so the
     socket's next minute is taken as newer; a complete bar is marked through
     its last, so a replayed minute cannot rewrite its close. */
  const start = Date.UTC(2026, 9, 3, 10, 0) / 1000;
  const r = barsFromRest({ error: [], result: { "BTC/EUR": [
    [start, "1", "1", "1", "2", "1", "1", 1],
    [start + 900, "2", "2", "2", "3", "2", "2", 1],
  ] } }, "day");
  assert.ok("bars" in r);
  assert.equal(r.bars[0]!.through, at("10:14"));
  assert.equal(r.bars[1]!.through, at("10:15"));
});

test("the REST result is read under whatever key the feed chose, never the one asked for", () => {
  const r = barsFromRest({ error: [], result: { XXBTZEUR: [[1790417700, "1", "1", "1", "2", "1", "1", 1]], last: 0 } }, "day");
  assert.ok("bars" in r && r.bars.length === 1);
});

test("an unknown pair is REFUSED in neutral words, not shown as an empty line", () => {
  assert.deepEqual(barsFromRest({ error: ["EQuery:Unknown asset pair"] }, "day"), { refused: NO_MARKET });
});

test("a throttled seed is RETRIED, never shown as a refusal", () => {
  assert.deepEqual(barsFromRest({ error: ["EGeneral:Too many requests"] }, "day"), { throttled: true });
  assert.deepEqual(barsFromRest({ error: ["EAPI:Rate limit exceeded"] }, "day"), { throttled: true });
});

test("each range's seed asks for its own interval and window, inside the 720-bar cap", () => {
  const now = Date.UTC(2026, 9, 4);
  for (const [key, r] of Object.entries(RANGES)) {
    const url = new URL(seedUrl("BTC/EUR", key as RangeKey, now));
    assert.equal(url.searchParams.get("interval"), String(r.intervalMin));
    assert.equal(Number(url.searchParams.get("since")), (now - r.windowMs) / 1000);
    // the cap includes the bar still forming
    assert.ok(r.windowMs / (r.intervalMin * 60_000) + 1 <= 720, `${key} would exceed the cap`);
  }
});

test("the subscription is ONE-MINUTE bars, the unit every range's interval is a multiple of", () => {
  const sub = JSON.parse(subscribeMessage(["BTC/EUR"]));
  assert.equal(sub.params.interval, 1);
  for (const r of Object.values(RANGES)) assert.equal(r.intervalMin % sub.params.interval, 0);
});

test("a socket minute is keyed on interval_begin — nanosecond precision and all", () => {
  /* `timestamp` is the bar's END and deprecated; `interval_begin` is its start
     with nine fractional digits. Keying on the end would put every minute in
     the next bar along at each boundary. */
  const evs = readMessage(JSON.stringify({
    channel: "ohlc", type: "update",
    data: [{
      symbol: "BTC/EUR", open: 75383.1, high: 75385.4, low: 75365.2, close: 75368,
      interval_begin: "2026-10-03T22:14:00.000000000Z", interval: 1,
      timestamp: "2026-10-03T22:15:00.000000Z",
    }],
  }));
  assert.deepEqual(evs, [{ kind: "tick", pair: "BTC/EUR", tick: tick("22:14", 75383.1, 75368) }]);
});

test("a refused subscription names its pair, so only that coin says why", () => {
  const evs = readMessage(JSON.stringify({
    error: "Currency pair not supported FAKE/EUR", method: "subscribe", success: false, symbol: "FAKE/EUR",
  }));
  assert.deepEqual(evs, [{ kind: "refused", pair: "FAKE/EUR", reason: NO_MARKET }]);
});

test("heartbeats, status and acknowledgements are not ticks", () => {
  for (const m of [
    { channel: "heartbeat" },
    { channel: "status", type: "update", data: [{ system: "online" }] },
    { method: "subscribe", success: true, result: { channel: "ohlc", symbol: "BTC/EUR" } },
  ]) assert.deepEqual(readMessage(JSON.stringify(m)), []);
  assert.deepEqual(readMessage("not json"), []);
});

test("minutes fold into the range's bar that contains them, opening one at each boundary", () => {
  let s: LiveBar[] = [];
  s = foldTick(s, tick("10:00", 100, 101), "day");
  s = foldTick(s, tick("10:07", 101, 104), "day");
  s = foldTick(s, tick("10:14", 104, 103), "day");
  s = foldTick(s, tick("10:15", 103, 106), "day");
  /* One fifteen-minute bar opened at the first minute's open and closed at the
     last's; the next minute starts the next bar. */
  assert.deepEqual(s, [bar("10:00", 100, 103, "10:14"), bar("10:15", 103, 106)]);
  /* The same minutes on the hourly range are one bar. */
  let h: LiveBar[] = [];
  for (const k of [tick("10:00", 100, 101), tick("10:15", 103, 106)]) h = foldTick(h, k, "week");
  assert.deepEqual(h, [bar("10:00", 100, 106, "10:15")]);
});

test("a REPLAYED minute does not rewrite a close a later minute already set", () => {
  /* A reconnect replays the last ten minutes. Folding 10:05 after 10:09 would
     put the bar's close back four minutes, and the price tile with it. */
  const s = [bar("10:00", 100, 109, "10:09")];
  assert.equal(foldTick(s, tick("10:05", 104, 105), "day"), s);
  /* The minute being formed restates itself, and does update. */
  assert.equal(foldTick(s, tick("10:09", 108, 110), "day")[0]!.close, 110);
});

test("a minute older than the whole line is dropped", () => {
  const s = [bar("10:00", 1, 1), bar("10:15", 1, 1)];
  assert.equal(foldTick(s, tick("09:00", 9, 9), "day"), s);
});

test("the window is TIME, not a count — a slept laptop does not stretch it", () => {
  /* A tab asleep for a day reconnects and appends today's bar to a seed that
     ended yesterday. Capped by count, the line would span two days under a day's label. */
  const old = Array.from({ length: 10 }, (_, i) => ({
    t: new Date(Date.UTC(2026, 9, 3, 0, 0) + i * 900_000).toISOString(), open: 1, close: 1,
    through: new Date(Date.UTC(2026, 9, 3, 0, 14) + i * 900_000).toISOString(),
  }));
  const later: Tick = { t: new Date(Date.UTC(2026, 9, 4, 6, 0)).toISOString(), open: 2, close: 2 };
  assert.equal(foldTick(old, later, "day").length, 1);
});

test("the feed offers every shared range, each in its own bar", () => {
  assert.deepEqual(Object.keys(RANGES), [...RANGE_KEYS]);
  assert.deepEqual(RANGES.month, { intervalMin: 240, windowMs: 30 * 24 * 3_600_000 });
  assert.deepEqual(RANGES.year, { intervalMin: 1440, windowMs: 365 * 24 * 3_600_000 });
  assert.deepEqual(RANGES.day, { intervalMin: 15, windowMs: 24 * 3_600_000 });
  assert.deepEqual(RANGES.week, { intervalMin: 60, windowMs: 7 * 24 * 3_600_000 });
  for (const r of Object.values(RANGES)) assert.deepEqual(Object.keys(r).sort(), ["intervalMin", "windowMs"]);
});

test("a tick folds into EVERY range at once", () => {
  const s = { "BTC/EUR": coin() };
  const next = applyEvent(s, { kind: "tick", pair: "BTC/EUR", tick: tick("10:07", 1, 2) });
  for (const k of RANGE_KEYS) {
    assert.equal(next["BTC/EUR"]!.series[k].length, 1, k);
  }
});

test("a seed after the socket fills the past in, keeping the SEED's open and the later close", () => {
  /* The socket connected at 10:07, so its 10:00 bar opened mid-bar. The seed
     knows the true open; the socket knows the later close. */
  const s = { "BTC/EUR": coin({ "day": [bar("10:00", 104, 107, "10:09")] }) };
  const next = applySeed(s, "BTC/EUR", "day", { bars: [bar("09:45", 98, 100, "09:59"), bar("10:00", 100, 105, "10:00")] });
  assert.deepEqual(next["BTC/EUR"]!.series["day"], [bar("09:45", 98, 100, "09:59"), bar("10:00", 100, 107, "10:09")]);
});

test("a refused seed is recorded only while the socket has said nothing better", () => {
  const empty = { "BTC/EUR": coin() };
  assert.equal(applySeed(empty, "BTC/EUR", "day", { refused: NO_MARKET })["BTC/EUR"]!.refused, NO_MARKET);
  const live = { "BTC/EUR": coin({ week: [bar("10:00", 1, 1)] }) };
  assert.equal(applySeed(live, "BTC/EUR", "day", { refused: "Rate limit" })["BTC/EUR"]!.refused, undefined);
  assert.equal(applySeed(live, "BTC/EUR", "day", { throttled: true }), live);
});

test("events for a pair this view never asked for change nothing", () => {
  const s = { "BTC/EUR": coin() };
  assert.equal(applyEvent(s, { kind: "tick", pair: "ETH/EUR", tick: tick("10:00", 1, 1) }), s);
  const refused = applyEvent(s, { kind: "refused", pair: "BTC/EUR", reason: NO_MARKET });
  assert.equal(refused["BTC/EUR"]!.refused, NO_MARKET);
  const back = applyEvent(refused, { kind: "tick", pair: "BTC/EUR", tick: tick("10:00", 1, 1) });
  assert.equal(back["BTC/EUR"]!.refused, undefined, "a tick after a refusal means the pair answered");
});

test("a coin that arrives after mount is ADDED, and what was already streaming is kept", () => {
  const s = { "BTC/EUR": coin({ "day": [bar("10:00", 1, 1)] }) };
  const next = withPairs(s, [{ coin: "BTC", pair: "BTC/EUR" }, { coin: "ETH", pair: "ETH/EUR" }]);
  assert.equal(next["BTC/EUR"], s["BTC/EUR"]);
  assert.deepEqual(next["ETH/EUR"]!.series["day"], []);
  assert.equal(withPairs(s, [{ coin: "BTC", pair: "BTC/EUR" }]), s, "unchanged pairs, unchanged state");
});

test("the change is measured over the bars DRAWN, from the first open to the last close", () => {
  const line = readLine([bar("10:00", 100, 101), bar("10:15", 101, 98), bar("10:30", 98, 110, "10:37")]);
  assert.ok(line);
  assert.equal(line.last, 110);
  assert.ok(Math.abs(line.change - 10) < 1e-9);
  assert.equal(line.since, at("10:00"));
  assert.equal(line.asOf, at("10:37"), "as of the latest minute seen, not the bar's start");
  assert.equal(readLine([]), null);
  assert.equal(readLine([bar("10:00", 0, 5)]), null, "a zero open is no base for a percentage");
});

test("only a `coin:` security is a coin with a live pair — an ETP with Bitcoin in its name is not", () => {
  assert.equal(coinOf("coin:btc"), "BTC");
  assert.equal(coinOf("DE000A27Z304"), null);
  assert.equal(coinOf("coin:"), null);
  assert.equal(coinOf(null), null);
});

test("the pair is in the reporting currency and no other", () => {
  assert.equal(krakenPair("btc", "eur"), "BTC/EUR");
});

test("a seed records that its range ANSWERED, even with no bars", () => {
  /* So a coin with no trades in the window can be told apart from one whose
     seed has not landed yet. */
  const s = applySeed({ "BTC/EUR": coin() }, "BTC/EUR", "week", { bars: [] });
  assert.equal(s["BTC/EUR"]!.seeded?.week, true);
  assert.equal(s["BTC/EUR"]!.seeded?.day, undefined);
});

test("an unknown feed error is shown in neutral words, never passed through", () => {
  /* The feed's own messages do not name it today, and nothing guarantees they
     never will. A reason on screen is the app's sentence, not the venue's. */
  assert.deepEqual(barsFromRest({ error: ["EService:Unavailable"] }, "day"), { refused: "the live feed refused the request" });
});

test("minutes fold into 4-hour bars on Month and daily bars on Year", () => {
  let m: LiveBar[] = [];
  for (const k of [tick("01:00", 100, 101), tick("03:59", 101, 103), tick("04:00", 103, 106)]) m = foldTick(m, k, "month");
  assert.deepEqual(m, [bar("00:00", 100, 103, "03:59"), bar("04:00", 103, 106)]);
  let y: LiveBar[] = [];
  for (const k of [tick("00:00", 100, 101), tick("23:59", 101, 105)]) y = foldTick(y, k, "year");
  assert.deepEqual(y, [bar("00:00", 100, 105, "23:59")]);
  y = foldTick(y, { t: "2026-10-04T00:00:00.000Z", open: 105, close: 107 }, "year");
  assert.deepEqual(y.map((b) => b.t), ["2026-10-03T00:00:00.000Z", "2026-10-04T00:00:00.000Z"]);
});

test("a Month and a Year seed union with the socket's bar by start, keeping the seed's open", () => {
  for (const [range, hour] of [["month", "04:00"], ["year", "00:00"]] as const) {
    const s = { "BTC/EUR": coin({ [range]: [bar(hour, 104, 107, "09:30")] }) };
    const earlier = range === "month" ? bar("00:00", 98, 100, "03:59") : { t: "2026-10-02T00:00:00.000Z", open: 98, close: 100, through: "2026-10-02T23:59:00.000Z" };
    const next = applySeed(s, "BTC/EUR", range, { bars: [earlier, bar(hour, 100, 105, hour)] });
    assert.deepEqual(next["BTC/EUR"]!.series[range], [earlier, bar(hour, 100, 107, "09:30")], range);
    assert.equal(next["BTC/EUR"]!.seeded?.[range], true, range);
  }
});

test("a seed that GAVE UP is its own answer: it keeps the socket's bars and marks the range given up", () => {
  const folded = applyEvent({ "BTC/EUR": coin() }, { kind: "tick", pair: "BTC/EUR", tick: tick("10:07", 1, 2) });
  const next = applySeed(folded, "BTC/EUR", "year", { bars: [], gaveUp: true });
  const c = next["BTC/EUR"]!;
  assert.equal(c.seeded?.year, true);
  assert.equal(c.gaveUp?.year, true);
  assert.deepEqual(c.series.year, folded["BTC/EUR"]!.series.year, "the folded bars are kept");
  assert.equal(c.gaveUp?.month, undefined, "only the range that gave up");
  assert.equal(c.seeded?.month, undefined);
  assert.equal(c.refused, undefined);
});

test("a later answer with bars clears the give-up", () => {
  const folded = applyEvent({ "BTC/EUR": coin() }, { kind: "tick", pair: "BTC/EUR", tick: tick("10:07", 1, 2) });
  const gave = applySeed(folded, "BTC/EUR", "month", { bars: [], gaveUp: true });
  const back = applySeed(gave, "BTC/EUR", "month", { bars: [bar("00:00", 1, 1, "03:59")] });
  assert.equal(back["BTC/EUR"]!.gaveUp?.month, undefined);
  assert.equal(back["BTC/EUR"]!.seeded?.month, true);
  assert.equal(back["BTC/EUR"]!.series.month.length, 2);
});
