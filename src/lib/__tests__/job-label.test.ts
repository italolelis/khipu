import assert from "node:assert/strict";
import { test } from "node:test";
import { describeJob, latestPerTarget } from "@/lib/job-label";
import type { Job } from "@/lib/jobs";

/* ---------------------------------------------------------------------------
   What a background job is called in the sync feed, and which runs it shows.

   THE FEED PRINTED THE RAW ID. "trading212" and "prices" are keys, not names,
   and "prices" answered nothing a reader would ask: prices of what, fetched
   from where? And it kept every run, so one source syncing four times was
   four identical rows repeating the same standing warning.
--------------------------------------------------------------------------- */

const job = (over: Partial<Job>): Job => ({
  id: 1, kind: "sync", target: "trading212", status: "done", phase: null,
  done: 0, total: null, message: "2 new", startedAt: 100, finishedAt: 110,
  result: null, resultExpiresAt: null, ...over,
});

test("A SOURCE IS NAMED THE WAY ITS CONNECTION IS", () => {
  assert.deepEqual(describeJob(job({ target: "trading212" })), { label: "Trading 212" });
  assert.deepEqual(describeJob(job({ target: "kraken" })), { label: "Kraken" });
});

test("THE PRICE REFRESH SAYS WHAT IT PRICES AND WHERE FROM", () => {
  const d = describeJob(job({ kind: "prices", target: null }));
  assert.equal(d.label, "Market prices");
  assert.match(d.about ?? "", /Yahoo Finance/);
  assert.match(d.about ?? "", /Binance/);
  assert.match(d.about ?? "", /ECB/);
});

test("an id nothing knows is shown as itself rather than dropped", () => {
  assert.deepEqual(describeJob(job({ kind: "sync", target: "gone-source" })), { label: "gone-source" });
});

test("ONE ROW PER SOURCE — THE LATEST — and a running one is never hidden", () => {
  const rows = latestPerTarget([
    job({ id: 4, target: "trading212", startedAt: 400 }),
    job({ id: 3, target: "trading212", startedAt: 300 }),
    job({ id: 2, kind: "prices", target: null, startedAt: 200 }),
    job({ id: 1, kind: "prices", target: null, startedAt: 100 }),
    job({ id: 5, target: "bunq", status: "failed", startedAt: 50 }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), [4, 2, 5]);
});
