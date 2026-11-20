import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { sessionContext } from "@/services/operation";
import { getNetWorth } from "@/services/net-worth";
import { createStateProvision, getRetirement } from "@/services/goals";
import { getFinanceData } from "@/db/queries";
import { saveProfile } from "@/lib/profile";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";

/* ---------------------------------------------------------------------------
   THE PROJECTED POT IS CONDITIONAL, NEVER STORED, NEVER SUMMED (khipu-private#65).

   Same three-way hold as state provision (khipu-private#63), for the same reason: the rule
   "a projection is not a balance" is only kept if breaking it fails a test. The
   read model net worth is built from carries no projection; and changing every
   assumption, or the date, moves no net-worth figure by a cent while the pot
   itself moves.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pp-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

const policy = (valueDate: string | null = "2026-03-31") => ({
  id: randomUUID(), name: "Policy", currentValue: 18_000, ...(valueDate ? { valueDate } : {}),
});

test("with no retirement preference the pot refuses, and says so", async () => {
  const { ctx, scope } = await fresh();
  await scope.store.pensions.upsert(policy());
  const r = await getRetirement(ctx, undefined);
  assert.equal(r.projection.kind, "refused");
  if (r.projection.kind === "refused") assert.equal(r.projection.reason, "no-retirement-date");
  assert.equal(r.assumptions.realReturn, DEFAULT_PREFERENCES.expectedRealReturn);
});

test("defaults come from the reader's preferences, and ride beside the figure", async () => {
  const { ctx, scope } = await fresh();
  await scope.store.pensions.upsert(policy());
  await saveProfile(scope, {
    preferences: { retirementDate: "2056-01-01", expectedRealReturn: 4, retirementMonthlyFunding: 250 },
  });
  const r = await getRetirement(ctx, undefined);
  assert.equal(r.projection.kind, "projected");
  if (r.projection.kind === "projected") {
    assert.deepEqual(r.projection.assumptions, {
      realReturn: 4, monthlyFunding: 250, retirementDate: "2056-01-01",
    });
    assert.equal(r.projection.basis, "todays-money");
    assert.ok(r.projection.pot > 18_000);
  }
});

test("a reported pension with no value date is a refusal, not an extrapolation", async () => {
  const { ctx, scope } = await fresh();
  await scope.store.pensions.upsert(policy(null));
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01" } });
  const r = await getRetirement(ctx, undefined);
  assert.equal(r.projection.kind, "refused");
  if (r.projection.kind === "refused") assert.equal(r.projection.reason, "reported-undated");
});

test("state provision is not in the pot", async () => {
  const { ctx, scope } = await fresh();
  await scope.store.pensions.upsert(policy());
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01", expectedRealReturn: 0 } });
  const before = await getRetirement(ctx, undefined);
  await createStateProvision(ctx, {
    name: "State", amount: 9_999, period: "month", startsOn: "2051-06-01", currency: "EUR",
  });
  const after = await getRetirement(ctx, undefined);
  assert.deepEqual(after.projection, before.projection);
});

test("the read model net worth is built from carries no projection", async () => {
  const { scope, ctx } = await fresh();
  await scope.store.pensions.upsert(policy());
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01", expectedRealReturn: 9 } });
  const projection = await getRetirement(ctx, undefined);
  const data = await getFinanceData(scope);
  assert.ok(!/projec|assumption|retirementDate/i.test(Object.keys(data).join()));
  assert.ok(!JSON.stringify(data).includes(String(Math.round((projection.projection as { pot: number }).pot))));
});

test("changing every assumption moves the pot and no net-worth figure", async () => {
  const { scope, ctx } = await fresh();
  await scope.store.pensions.upsert(policy());
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01", expectedRealReturn: 0 } });
  const before = await getNetWorth(ctx, undefined);
  const potBefore = (await getRetirement(ctx, undefined)).projection;
  await saveProfile(scope, {
    preferences: { retirementDate: "2066-01-01", expectedRealReturn: 8, retirementMonthlyFunding: 5_000 },
  });
  const after = await getNetWorth(ctx, undefined);
  const potAfter = (await getRetirement(ctx, undefined)).projection;
  assert.deepEqual(after.netWorth, before.netWorth);
  /* `data.meta.preferences` moves, because the assumptions are preferences; nothing summed does. */
  assert.equal(after.empty, before.empty);
  assert.equal(after.netWorth.pensions, 18_000, "pensions are counted at their value today");
  assert.ok(potBefore.kind === "projected" && potAfter.kind === "projected");
  if (potBefore.kind === "projected" && potAfter.kind === "projected") {
    assert.ok(potAfter.pot > potBefore.pot * 10, "the pot moved, the net worth did not");
  }
});
