import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import * as jobs from "@/lib/jobs";
import { sessionContext } from "@/services/operation";
import { dismissFinishedJobs } from "@/services/jobs";
import { getLogo } from "@/services/subscriptions";
import { updateProfile } from "@/services/profile";

/* ---------------------------------------------------------------------------
   THE READS AND WRITES THE LAST APP ADAPTERS WERE GIVEN IN khipu-private#258 (the app bar's
   "clear" and the logo route). Nothing here reaches the network: the logo
   cases are the ones that refuse BEFORE a fetch.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ad-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

test("CLEARING FINISHED JOBS KEEPS THE RUNNING ONE, WHICH IS THE SINGLE-FLIGHT LOCK", async () => {
  const { scope, ctx } = await fresh();
  const done = await jobs.start(scope, "sync", "a", "x");
  await jobs.finish(scope, done.id, "done", "ok");
  const running = await jobs.start(scope, "prices", null, "x");

  await dismissFinishedJobs(ctx);
  const left = await jobs.recentJobs(scope);
  assert.deepEqual(left.map((j) => j.id), [running.id]);
});

test("CLEARING JOBS IS A UI CONVENIENCE: NO API OPERATION IS NAMED FOR IT", async () => {
  /* It was `sessionOnly`, which ADR-0010 reserves for token management, Auth0 account
     security and credential storage. Clearing finished jobs is none of those, so it is
     on UI_ONLY in the parity test instead: an agent dismisses a job by id. */
  const { loadSpec, METHODS } = await import("@/api/spec");
  const ids = new Set<string>();
  for (const item of Object.values(loadSpec().paths)) for (const m of METHODS) { const id = item[m]?.operationId; if (id) ids.add(id); }
  assert.equal(ids.has("dismissFinishedJobs"), false);
  assert.ok(ids.has("dismissJob"));
});

test("A LOGO FOR A HOST THAT IS NOT PUBLIC IS REFUSED BEFORE ANY FETCH", async () => {
  const { ctx } = await fresh();
  for (const domain of ["localhost", "10.0.0.1", "not a host", "169.254.169.254"]) {
    assert.deepEqual(await getLogo(ctx, { domain }), { status: "none" }, domain);
  }
});

test("A READER WHO SWITCHED LOGO FETCHING OFF IS TOLD SO, NOT ASKED OVER THE NETWORK", async () => {
  const { ctx } = await fresh();
  await updateProfile(ctx, { preferences: { fetchLogos: false } });
  assert.deepEqual(await getLogo(ctx, { domain: "example.com" }), { status: "disabled" });
});

test("A CACHED LOGO IS SERVED WITHOUT A FETCH", async () => {
  const { scope, ctx } = await fresh();
  /* Real PNG signature bytes: a cached row is served only if its bytes sniff as a raster
     image (`servable` in lib/subscriptions/logo.ts), whatever type the row claims. */
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await scope.shared.logos.record({
    domain: "example.com", data: Buffer.from(png).toString("base64"), contentType: "image/png",
    fetchedAt: 1, failedAt: null, failure: null,
  });
  const out = await getLogo(ctx, { domain: "example.com" });
  assert.equal(out.status, "ok");
});
