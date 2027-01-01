import assert from "node:assert/strict";
import { test } from "node:test";
import { coinAnswer, coinOf, krakenPair, RANGES, seedUrl } from "../kraken-live";
import { RANGE_KEYS, type RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   Reading the coin feed, apart from the network.

   The payloads below are CAPTURED, not invented — taken from `/0/public/OHLC`
   on 2026-10-04 and trimmed. Every way the reading goes wrong is a believable
   line.
--------------------------------------------------------------------------- */

const bars = (rows: unknown[][], key = "BTC/EUR") => {
  const a = coinAnswer({ error: [], result: { [key]: rows, last: 0 } }, "day", "EUR");
  assert.ok("bars" in a);
  return a.bars;
};

test("the REST row is positional, and the CLOSE is index 4, not index 1", () => {
  /* `[time, open, high, low, close, vwap, volume, count]`. The open and the
     close are both plausible prices for the bar, so reading the wrong one is a
     line a bar behind itself that nothing on screen betrays. */
  const [b] = bars([[1790417700, "73860.9", "73911.0", "73855.5", "73881.5", "73887.0", "0.80", 80]]);
  assert.deepEqual([b!.open, b!.close], [73860.9, 73881.5]);
});

test("the REST result is read under whatever key the feed chose, never the one asked for", () => {
  assert.equal(bars([[1790417700, "1", "1", "1", "2", "1", "1", 1]], "XXBTZEUR").length, 1);
});

test("an unknown pair is REFUSED in neutral words; a throttle is the FEED, not the pair", () => {
  assert.deepEqual(coinAnswer({ error: ["EQuery:Unknown asset pair"] }, "day", "EUR"), { refused: "no live market in EUR" });
  for (const e of ["EGeneral:Too many requests", "EService:Unavailable"]) {
    assert.deepEqual(coinAnswer({ error: [e] }, "day", "EUR"), { down: e });
  }
  assert.ok("down" in coinAnswer({ error: [] }, "day", "EUR"));
});

test("the window is TIME, not a count: rows older than the range are dropped", () => {
  const row = (t: number) => [t, "1", "1", "1", "1", "1", "1", 1];
  const now = Date.UTC(2026, 9, 4) / 1000;
  assert.equal(bars([row(now - 2 * 86_400), row(now - 900), row(now)]).length, 2);
});

test("each range asks for its own interval and window, inside the 720-bar cap", () => {
  assert.deepEqual(Object.keys(RANGES), [...RANGE_KEYS]);
  const now = Date.UTC(2026, 9, 4);
  for (const [key, r] of Object.entries(RANGES)) {
    const url = new URL(seedUrl("BTC/EUR", key as RangeKey, now));
    assert.equal(url.searchParams.get("interval"), String(r.intervalMin));
    assert.equal(Number(url.searchParams.get("since")), (now - r.windowMs) / 1000);
    // the cap includes the bar still forming
    assert.ok(r.windowMs / (r.intervalMin * 60_000) + 1 <= 720, `${key} would exceed the cap`);
  }
});

test("only a `coin:` security is a coin with a pair — an ETP with Bitcoin in its name is not", () => {
  assert.equal(coinOf("coin:btc"), "BTC");
  assert.equal(coinOf("DE000A27Z304"), null);
  assert.equal(coinOf("coin:"), null);
  assert.equal(coinOf(null), null);
});

test("the pair is in the reporting currency and no other", () => {
  assert.equal(krakenPair("btc", "eur"), "BTC/EUR");
});
