import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor, transact } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   THE PRECOMPUTED RESULT STORE'S ONE PROMISE: SAVE ONLY IF NOTHING MOVED.
   ADR-0043, #130.

   The store-parity shape — the adapter comes from `DATABASE_ADAPTER`, so
   `npm run test:unit` runs this on SQLite and `npm run test:pg` on Postgres,
   and nothing here names either. It is the one test that drives the port
   directly rather than through `analysePerformance`, because the guarantee it
   checks is the port's own: a result worked out from inputs that changed while
   it was being worked out must not be left behind as though it were current.

   A refused save is the case that matters, and it is the one a lazy adapter
   gets wrong silently — an upsert that ignores the counters passes every test
   that only checks a save landed.

   FRESH IDS PER TEST, because the store is shared across the whole run on both
   adapters (`store-parity.test.ts` § the fixtures are per-run and unique).
--------------------------------------------------------------------------- */

const KEY = { params: '{"from":""}', day: "2026-12-15", version: 1 };

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `precomputed-${randomUUID()}@example.invalid` });
  return scope;
}

test(`the precomputed store is answered by the ${adapter} adapter`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("A COUNTER NOTHING HAS MOVED READS ZERO, as a number, on both adapters", async () => {
  const scope = await reader();
  const { market, ...own } = await scope.store.precomputed.counters(["transactions", "holdings", "settings", "market"]);
  assert.deepEqual(own, { transactions: 0, holdings: 0, settings: 0 });
  /* The shared one is every reader's, and other files' price writes have moved
     it on this store (#132), so only its type is this test's. */
  assert.equal(typeof market, "number");
});

test("A SAVE WHOSE COUNTERS STILL MATCH LANDS, and reads back whole", async () => {
  const scope = await reader();
  const counters = await scope.store.precomputed.counters(["transactions", "market"]);
  const saved = await scope.store.precomputed.saveIfUnchanged("performance", KEY, counters, '{"twr":1.5}');
  assert.equal(saved, true);

  assert.deepEqual(await scope.store.precomputed.read("performance", KEY), {
    counters, result: '{"twr":1.5}',
  });
});

test("A SAVE IS REFUSED WHEN ANY NAMED COUNTER MOVED SINCE IT WAS READ", async () => {
  const scope = await reader();
  const counters = await scope.store.precomputed.counters(["transactions", "holdings"]);
  await scope.store.precomputed.advance(["holdings"]);

  const saved = await scope.store.precomputed.saveIfUnchanged("performance", KEY, counters, "{}");
  assert.equal(saved, false, "a result built from superseded inputs was saved");
  assert.equal(await scope.store.precomputed.read("performance", KEY), null, "a refused save wrote anyway");

  /* And the refusal is about the counters, not the key: read them again and
     the same save is accepted. */
  const fresh = await scope.store.precomputed.counters(["transactions", "holdings"]);
  assert.deepEqual(fresh, { transactions: 0, holdings: 1 });
  assert.equal(await scope.store.precomputed.saveIfUnchanged("performance", KEY, fresh, "{}"), true);
});

test("A COUNTER THE RESULT DOES NOT NAME DOES NOT REFUSE IT", async () => {
  /* ADR-0043: each kind names the counters it depends on, so a renamed Category
     does not discard portfolio performance. */
  const scope = await reader();
  const counters = await scope.store.precomputed.counters(["transactions"]);
  await scope.store.precomputed.advance(["settings"]);
  assert.equal(await scope.store.precomputed.saveIfUnchanged("performance", KEY, counters, "{}"), true);
});

test("A LATER DAY REPLACES THE EARLIER ONE for the same key, rather than accumulating", async () => {
  const scope = await reader();
  const counters = await scope.store.precomputed.counters(["transactions"]);
  await scope.store.precomputed.saveIfUnchanged("performance", KEY, counters, '"yesterday"');
  const today = { ...KEY, day: "2026-12-16" };
  await scope.store.precomputed.saveIfUnchanged("performance", today, counters, '"today"');

  assert.equal(await scope.store.precomputed.read("performance", KEY), null, "yesterday's row survived");
  assert.equal((await scope.store.precomputed.read("performance", today))?.result, '"today"');
});

test("A READ MISSES ON ANOTHER DAY OR ANOTHER CALCULATION VERSION", async () => {
  const scope = await reader();
  const counters = await scope.store.precomputed.counters(["transactions"]);
  await scope.store.precomputed.saveIfUnchanged("performance", KEY, counters, "{}");

  assert.equal(await scope.store.precomputed.read("performance", { ...KEY, day: "2026-12-16" }), null);
  assert.equal(await scope.store.precomputed.read("performance", { ...KEY, version: 2 }), null);
  assert.equal(await scope.store.precomputed.read("performance", { ...KEY, params: "{}" }), null);
});

test("A READER'S COUNTERS AND RESULTS ARE THEIR OWN", async () => {
  const a = await reader();
  const b = await reader();
  await a.store.precomputed.advance(["transactions"]);
  assert.deepEqual(await b.store.precomputed.counters(["transactions"]), { transactions: 0 },
    "one reader's write moved another reader's counter");

  await a.store.precomputed.saveIfUnchanged(
    "performance", KEY, await a.store.precomputed.counters(["transactions"]), '"a"');
  assert.equal(await b.store.precomputed.read("performance", KEY), null,
    "reader B was handed reader A's stored result");
});

test("A ROLLED-BACK ADVANCE MOVES NOTHING", async () => {
  /* The counter moves in the write's own transaction (ADR-0043), so a write
     that unwinds takes its advance with it. #131 builds every write path on
     this; it is checked here, on the primitive, on both adapters. */
  const scope = await reader();
  await assert.rejects(transact(scope, async (tx) => {
    await tx.store.precomputed.advance(["transactions"]);
    throw new Error("unwind");
  }), /unwind/);
  assert.deepEqual(await scope.store.precomputed.counters(["transactions"]), { transactions: 0 });
});
