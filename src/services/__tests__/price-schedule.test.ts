import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import * as jobs from "@/lib/jobs";
import { PRICE_JOB_KIND, PRICE_JOB_PHASE } from "@/lib/prices/refresh-job";
import { considerEveryReader, startPriceSchedule } from "@/services/price-schedule";

/* ---------------------------------------------------------------------------
   THE SCHEDULE ASKS FOR EVERY READER AND DECIDES NOTHING. No network: each reader
   here is cooled off or already pulling, so a run that would fetch is refused the
   way a page load's is.
--------------------------------------------------------------------------- */

const NOW = "2026-10-06T12:00:00.000Z";
const cooled = async () => {
  const scope = await reader();
  await scope.store.settings.set("prices.lastAutoRefresh", "2026-10-06T11:59:00.000Z");
  return scope;
};
const reader = async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ps-${scope.userId}@example.invalid` });
  return scope;
};

test("EVERY READER IS CONSIDERED, AND THE PAGE LOAD'S COOLDOWN HOLDS FOR THE SCHEDULE", async () => {
  const [a, b] = [await cooled(), await cooled()];
  const out = await considerEveryReader({ now: NOW, readers: [a.userId, b.userId] });
  assert.deepEqual(out, { started: 0, failed: 0 });
  const today = new Date().toISOString().slice(0, 10);
  for (const s of [a, b]) {
    assert.equal(await s.store.healthScores.has(today), true, "the reader was reached");
    assert.equal((await jobs.recentJobs(s)).length, 0, "and nothing was fetched");
  }
});

test("A REFRESH ALREADY RUNNING IS LEFT ALONE: the schedule claims the same job as everyone else", async () => {
  const s = await reader();
  await jobs.start(s, PRICE_JOB_KIND, null, PRICE_JOB_PHASE);
  assert.deepEqual(await considerEveryReader({ now: NOW, readers: [s.userId] }), { started: 0, failed: 0 });
  assert.equal((await jobs.recentJobs(s)).length, 1);
});

test("ONE READER'S FAILURE DOES NOT KEEP THE NEXT FROM BEING CONSIDERED", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const after = await cooled();
  const out = await considerEveryReader({ now: NOW, readers: ["no-such-reader", after.userId] });
  assert.deepEqual(out, { started: 0, failed: 1 });
  assert.equal(logged.mock.callCount(), 1);
  assert.equal(await after.store.healthScores.has(new Date().toISOString().slice(0, 10)), true);
});

test("A SWEEP THAT THROWS IS ASKED AGAIN, NEVER OVERLAPS ITSELF, AND STOPS WHEN TOLD", async (t) => {
  t.mock.method(console, "error", () => {});
  let calls = 0, inside = 0, most = 0;
  let third!: () => void;
  const reached = new Promise<void>((r) => { third = r; });
  const stop = startPriceSchedule(async () => {
    calls++; inside++; most = Math.max(most, inside);
    await new Promise((r) => setTimeout(r, 10));
    inside--;
    if (calls === 3) third();
    if (calls === 1) throw new Error("the database is not up yet");
  }, { first: 1, every: 1 });
  const alive = setInterval(() => {}, 5);   // the schedule's own timer is unref'd
  await reached;
  stop();
  const at = calls;
  await new Promise((r) => setTimeout(r, 40));
  clearInterval(alive);
  assert.equal(calls, at, "nothing after stop");
  assert.equal(most, 1);
});
