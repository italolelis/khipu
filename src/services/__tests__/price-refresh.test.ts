import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import * as jobs from "@/lib/jobs";
import { PRICE_JOB_KIND, PRICE_JOB_PHASE } from "@/lib/prices/refresh-job";
import { PermissionDenied, systemContext, type Ctx } from "@/services/operation";
import { considerPriceRefresh } from "@/services/prices";

/* ---------------------------------------------------------------------------
   THE AUTOMATIC PRICE REFRESH HAS ONE START PATH (khipu-private#258): the same Operation as
   `POST /price-refreshes`. These run with no network, so they exercise the
   refusals: a run that would START is the one thing here that fetches.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pr-${scope.userId}@example.invalid` });
  return { scope, ctx: systemContext(scope) };
}

test("A REFRESH ATTEMPTED A MINUTE AGO IS NOT STARTED AGAIN, AND NO JOB IS CLAIMED", async () => {
  const { scope, ctx } = await fresh();
  const now = "2026-10-06T12:00:00.000Z";
  await scope.store.settings.set("prices.lastAutoRefresh", "2026-10-06T11:59:00.000Z");

  const out = await considerPriceRefresh(ctx, { now });
  assert.equal(out.started, false);
  assert.equal(out.why, "cooling-off");
  assert.equal((await jobs.recentJobs(scope)).length, 0);
});

test("A REFRESH ALREADY RUNNING IS REFUSED THROUGH THE SAME CLAIM, NOT SWALLOWED", async () => {
  const { scope, ctx } = await fresh();
  await jobs.start(scope, PRICE_JOB_KIND, null, PRICE_JOB_PHASE);

  const out = await considerPriceRefresh(ctx, { now: "2026-10-06T12:00:00.000Z" });
  assert.equal(out.started, false);
  assert.equal(out.why, "already-running");
  assert.equal((await jobs.recentJobs(scope)).length, 1, "no second job was claimed");
  assert.deepEqual(
    (await scope.store.audit.list(10)).map((r) => r.operation), [],
    "the refused claim rolled back and audited nothing",
  );
});

test("A TOKEN WITHOUT THE PORTFOLIO WRITE PERMISSION CANNOT CONSIDER A REFRESH", async () => {
  const { scope } = await fresh();
  const ctx: Ctx = { scope, actor: { kind: "PAT", id: "t", permissions: ["khipu.read"] } };
  await assert.rejects(considerPriceRefresh(ctx), PermissionDenied);
});

test("THE DAILY HEALTH SNAPSHOT RIDES THE PAGE-LOAD TRIGGER, ONCE A DAY", async () => {
  /* It used to ride the Source sync trigger, which ADR-0017 removed. The trend still
     wants a point on a day nothing was imported, synced or advised. */
  const { scope, ctx } = await fresh();
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(await scope.store.healthScores.has(today), false);

  await considerPriceRefresh(ctx, { now: new Date().toISOString() });
  assert.equal(await scope.store.healthScores.has(today), true);
});
