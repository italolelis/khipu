import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE RETIREMENT FINDING IN `buildSignals`, on the test store.

   Two things only a wired test can see: that the finding reaches the report and
   states the Retirement panel's own figures, and that the reading under it is
   computed ONCE per request however many callers want it (the Goal ladder, the
   panel, the finding).

   `memo` is a deliberate no-op outside a React request, so it is replaced here
   with a Map that lives for the test: the closest thing to one request. The read
   is counted at the stored state provision list, which `retirementReading` asks
   for exactly once per computation.
--------------------------------------------------------------------------- */

const requestStore = new Map<string, unknown>();
mock.module("@/lib/cache", {
  namedExports: {
    memo: <T,>(key: string, fn: () => T): T => {
      if (!requestStore.has(key)) requestStore.set(key, fn());
      return requestStore.get(key) as T;
    },
    invalidate: () => {},
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { saveProfile } = await import("@/lib/profile");
const { computeSignals } = await import("@/lib/signals");
const { getRetirement, createPension } = await import("@/services/goals");
const { computeLadder } = await import("@/lib/ai/goal-suggestions");
const { sessionContext } = await import("@/services/operation");

async function reader(preferences: Record<string, unknown>) {
  requestStore.clear();
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rs-${scope.userId}@example.invalid` });
  await saveProfile(scope, { preferences });
  await createPension(sessionContext(scope), { name: "Policy", currentValue: 100_000, valueDate: "2025-03-31" });
  return { scope, ctx: sessionContext(scope) };
}

/** A target of 2,000 a month, 30 years out: far enough that no day's date can make the pot refuse. */
const SET_UP = { targetRetirementIncome: 2_000, withdrawalRate: 4, expectedRealReturn: 0, retirementDate: "2099-01-01" };

test("a Shortfall reaches the report with the Retirement panel's own figures", async () => {
  const { scope, ctx } = await reader(SET_UP);
  const panel = await getRetirement(ctx);
  assert.equal(panel.shortfall.kind, "shortfall");
  if (panel.shortfall.kind !== "shortfall") return;

  const report = await computeSignals(scope);
  const found = [...report.worthAttention, ...report.worthMoney].filter((s) => s.domain === "retirement");
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "retirement-shortfall");
  assert.equal(found[0].annualValue, undefined);
  assert.ok(report.worthAttention.includes(found[0]));
  assert.ok(found[0].title.includes(panel.shortfall.perMonth.toLocaleString("en", {
    style: "currency", currency: panel.currency, minimumFractionDigits: 0, maximumFractionDigits: 0,
  })), `${found[0].title} should state the panel's ${panel.shortfall.perMonth}`);
});

test("a reader with no target set is told nothing about retirement", async () => {
  const { scope } = await reader({ ...SET_UP, targetRetirementIncome: 0 });
  const report = await computeSignals(scope);
  assert.deepEqual([...report.worthAttention, ...report.worthMoney].filter((s) => s.domain === "retirement"), []);
});

test("the reading is computed once per request, shared by the finding, the panel and the Goal ladder", async () => {
  const { scope } = await reader(SET_UP);
  let reads = 0;
  /* `scope.store` hands out its repositories lazily, so the count is taken by wrapping the
     store itself, and all three callers are given the wrapped scope. */
  const counted = {
    ...scope,
    store: new Proxy(scope.store, {
      get: (target, key, receiver) => key === "stateProvisions"
        ? { ...target.stateProvisions, list: async () => { reads++; return target.stateProvisions.list(); } }
        : Reflect.get(target, key, receiver),
    }),
  };

  await computeSignals(counted);
  await getRetirement(sessionContext(counted));
  await computeLadder(counted);
  assert.equal(reads, 1);
});
