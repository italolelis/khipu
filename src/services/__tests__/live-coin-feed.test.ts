import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { liveFeed } from "@/services/prices";

/* ---------------------------------------------------------------------------
   The coin half of the live feed's outbound call, with `fetch` replaced: what is
   remembered, for how long, and what is asked again. Nothing reaches the
   network. The cache is module-wide, so each test uses pairs of its own.
--------------------------------------------------------------------------- */

const bar = { error: [], result: { X: [[1_790_000_000, "10", "0", "0", "11", "0", "0", 1]], last: 0 } };
const unknown = { error: ["EQuery:Unknown asset pair"] };

type Reply = (pair: string) => Response;
const json: (body: unknown) => Response = (body) => new Response(JSON.stringify(body), { status: 200 });

/** Replace `fetch` and the clock; `asked` lists every pair requested. */
async function withFeed(reply: Reply, run: (t: { asked: string[]; tick: (ms: number) => void }) => Promise<void>) {
  const asked: string[] = [];
  let now = Date.parse("2026-10-02T12:00:00.000Z");
  const clock = mock.method(Date, "now", () => now);
  const net = mock.method(globalThis, "fetch", async (url: string) => {
    const pair = new URL(url).searchParams.get("pair")!;
    asked.push(pair);
    return reply(pair);
  });
  try {
    await run({ asked, tick: (ms) => { now += ms; } });
  } finally {
    net.mock.restore();
    clock.mock.restore();
  }
}

test("one batch per range and pair set for thirty seconds, all read at one instant", () =>
  withFeed(() => json(bar), async ({ asked, tick }) => {
    const first = await liveFeed.fetchCoins(["AA/EUR", "AB/EUR"], "day");
    assert.equal(first.asOf, "2026-10-02T12:00:00.000Z");
    assert.ok("bars" in first.answers["AA/EUR"]! && "bars" in first.answers["AB/EUR"]!);
    tick(29_000);
    assert.equal((await liveFeed.fetchCoins(["AB/EUR", "AA/EUR"], "day")).asOf, first.asOf);
    assert.equal(asked.length, 2);
    await liveFeed.fetchCoins(["AA/EUR", "AB/EUR"], "week");
    assert.equal(asked.length, 4, "another range is another question");
    tick(2_000);
    await liveFeed.fetchCoins(["AA/EUR", "AB/EUR"], "day");
    assert.equal(asked.length, 6);
  }));

test("an unknown pair is remembered ten minutes with its reason; a blip is not", () =>
  withFeed((pair) => (pair === "BA/EUR" ? json(unknown) : new Response("busy", { status: 503 })), async ({ asked, tick }) => {
    const first = await liveFeed.fetchCoins(["BA/EUR", "BB/EUR"], "day");
    assert.deepEqual(first.answers["BA/EUR"], { refused: "no live market in EUR" });
    assert.ok("down" in first.answers["BB/EUR"]!);
    tick(31_000);
    asked.length = 0;
    const second = await liveFeed.fetchCoins(["BA/EUR", "BB/EUR"], "week");
    assert.deepEqual(asked, ["BB/EUR"], "the refused pair is not asked, on any range");
    assert.deepEqual(second.answers["BA/EUR"], { refused: "no live market in EUR" });
    tick(10 * 60_000);
    asked.length = 0;
    await liveFeed.fetchCoins(["BA/EUR"], "day");
    assert.deepEqual(asked, ["BA/EUR"]);
  }));

test("a batch in which nothing answered is not cached; a throttle and an unreadable body are the feed down", () =>
  withFeed((pair) => (pair === "CA/EUR"
    ? json({ error: ["EGeneral:Too many requests"] })
    : new Response("<html>", { status: 200 })), async ({ asked }) => {
    const out = await liveFeed.fetchCoins(["CA/EUR", "CB/EUR"], "day");
    assert.ok("down" in out.answers["CA/EUR"]! && "down" in out.answers["CB/EUR"]!);
    await liveFeed.fetchCoins(["CA/EUR", "CB/EUR"], "day");
    assert.equal(asked.length, 4);
  }));

test("no pairs is no request", () =>
  withFeed(() => json(bar), async ({ asked }) => {
    assert.deepEqual((await liveFeed.fetchCoins([], "day")).answers, {});
    assert.deepEqual(asked, []);
  }));

test("four requests at most in flight, under one deadline for the whole batch", async () => {
  let inFlight = 0, most = 0;
  const signals = new Set<AbortSignal>();
  const net = mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    signals.add(init.signal!);
    most = Math.max(most, ++inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight--;
    return json(bar);
  });
  try {
    await liveFeed.fetchCoins(Array.from({ length: 10 }, (_, i) => `D${i}/EUR`), "day");
    assert.equal(most, 4);
    assert.equal(signals.size, 1);
  } finally {
    net.mock.restore();
  }
});
