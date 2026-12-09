import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { baselineFor } from "@/lib/baseline-read";

/* ---------------------------------------------------------------------------
   FRESHNESS COUNTS A BANK READ THROUGH THE READER'S OWN APPLICATION (story 39).

   `baselineFor` read `connections.list()` (API rows only) and needed an API
   adapter, so an Aggregator bank held no month open and could never be named
   "gone quiet". An Aggregator Connection counts now; bunq, holding both Routes
   while compared, is counted once through its API row, and through its
   Aggregator row once the API Route is retired.
--------------------------------------------------------------------------- */

const DAY = 86_400;
const ago = (days: number) => Math.floor(Date.now() / 1000) - days * DAY;

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `fresh-${scope.userId}@example.invalid` });
  return scope;
}

test("A BANK CONNECTION THAT STOPPED SYNCING IS NAMED, AND HOLDS ITS MONTH OPEN", async () => {
  const scope = await user();
  await scope.store.connections.save("enablebanking:DE:example-bank", {
    label: "Example Bank", status: "connected", lastSyncedAt: ago(20),
  }, "aggregator");
  const { gaps, baseline } = await baselineFor(scope);
  assert.deepEqual(gaps.map((g) => [g.name, g.failing]), [["Example Bank", false]]);
  assert.equal(baseline.heldBackBy?.name, "Example Bank");
});

test("A BANK CONNECTION SYNCED THIS MORNING IS NOT A GAP, AND A NEVER-SYNCED ONE IS A SETUP STEP", async () => {
  const scope = await user();
  await scope.store.connections.save("enablebanking:DE:fresh-bank", { label: "Fresh Bank", status: "connected", lastSyncedAt: ago(0) }, "aggregator");
  await scope.store.connections.save("enablebanking:DE:new-bank", { label: "New Bank", status: "configured" }, "aggregator");
  assert.deepEqual((await baselineFor(scope)).gaps, []);
});

test("A SOURCE HOLDING BOTH ROUTES IS COUNTED ONCE: THE API ROW WHILE COMPARING, THE BANK ROW AFTER THE SWITCH", async () => {
  const comparing = await user();
  await comparing.store.connections.save("bunq", { secret: "x", status: "connected", lastSyncedAt: ago(20) });
  await comparing.store.connections.save("bunq", { label: "bunq", status: "connected", lastSyncedAt: ago(1) }, "aggregator");
  const a = await baselineFor(comparing);
  assert.deepEqual(a.gaps.map((g) => g.name), ["bunq"], "the API row imports, and it is the stale one");

  const switched = await user();
  await switched.store.connections.save("bunq", { secret: "x", status: "connected", lastSyncedAt: ago(20), lastDay: "2026-11-01" });
  await switched.store.connections.save("bunq", { label: "bunq", status: "connected", lastSyncedAt: ago(1) }, "aggregator");
  assert.deepEqual((await baselineFor(switched)).gaps, [], "retired API row ignored; bunq is counted through its fresh bank row");
});
