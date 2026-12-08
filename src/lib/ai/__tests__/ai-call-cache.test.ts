import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   Caching is measured, not assumed (ADR-0037): `ai_calls` keeps the cached and
   cache-write tokens of every call, and `aiSpend` totals them, so a run that
   was meant to hit the cache can be seen to have hit it. The port has no
   per-row read, so the totals are the seam.
--------------------------------------------------------------------------- */

const { scopeFor } = await import("@/lib/scope");
const { recordCall, aiSpend } = await import("../config");

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cache-${scope.userId}@example.invalid` });
  return scope;
}

test("cached and cache-write tokens are stored and totalled per scope", async () => {
  const scope = await reader();
  const other = await reader();
  const r = { model: "m", promptTokens: 2000, completionTokens: 10, costUsd: 0.01 };
  await recordCall(scope, "work-expense", { ...r, cachedTokens: 1500, cacheWriteTokens: 300 }, 5);
  await recordCall(scope, "work-expense", { ...r, cachedTokens: 1800, cacheWriteTokens: 0 }, 5);
  await recordCall(other, "work-expense", { ...r, cachedTokens: 999, cacheWriteTokens: 999 }, 5);
  const spend = await aiSpend(scope);
  assert.equal(spend.calls, 2);
  assert.equal(spend.cachedTokens, 3300);
  assert.equal(spend.cacheWriteTokens, 300);
  assert.equal(typeof spend.cachedTokens, "number", "a bigint string from Postgres would fail here");
});

test("a call that reports no cache fields, like every existing task, records zero", async () => {
  const scope = await reader();
  await recordCall(scope, "categorise", { model: "m", promptTokens: 5, completionTokens: 5, costUsd: 0 }, 1);
  const spend = await aiSpend(scope);
  assert.equal(spend.calls, 1);
  assert.equal(spend.cachedTokens, 0);
  assert.equal(spend.cacheWriteTokens, 0);
});

test("a reader with no calls has zero cached tokens, not null", async () => {
  const spend = await aiSpend(await reader());
  assert.deepEqual(spend, { calls: 0, totalUsd: 0, cachedTokens: 0, cacheWriteTokens: 0 });
});
