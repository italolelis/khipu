import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { getNetWorth } from "@/services/net-worth";
import { createPension, deletePension, updatePension } from "@/services/pensions";

/* ---------------------------------------------------------------------------
   A REPORTED PENSION THROUGH ITS SERVICE (khipu-private#60): recorded with the day its
   provider gave, edited without losing what the form never sends, removed, and
   never reachable from another reader's scope. Read back through Net worth, the
   Operation whose total counts it, since the Retirement reading left core (#173).
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pen-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

const draft = { name: "Policy", kind: "private", currentValue: 18_000, valueDate: "2026-03-31" };

test("a recorded pension reads back with its value and the date the provider gave, inside net worth", async () => {
  const { ctx } = await fresh();
  const made = await createPension(ctx, draft);
  const nw = await getNetWorth(ctx, undefined);
  const row = nw.data.pensions.find((p) => p.id === made.id)!;
  assert.equal(row.currentValue, 18_000);
  assert.equal(row.valueDate, "2026-03-31");
  assert.equal(nw.netWorth.pensions, 18_000, "counted under Pensions");
});

test("a pension with no date, or one in the future, is refused and writes nothing", async () => {
  const { ctx } = await fresh();
  await assert.rejects(() => createPension(ctx, { ...draft, valueDate: "" }), OperationRefused);
  await assert.rejects(() => createPension(ctx, { ...draft, valueDate: "2999-01-01" }), OperationRefused);
  await assert.rejects(() => createPension(ctx, { ...draft, currentValue: -1 }), OperationRefused);
  assert.equal((await getNetWorth(ctx, undefined)).data.pensions.length, 0);
});

test("an edit changes what it names and keeps the columns the form never sends", async () => {
  const { scope, ctx } = await fresh();
  const made = await createPension(ctx, draft);
  /* Columns this reading has no field for are set directly, as the legacy seed does. */
  await scope.store.pensions.upsert({
    id: made.id, name: "Policy", currentValue: 18_000, valueDate: "2026-03-31",
    monthlyContribution: 250, projectedValue: 90_000, retirementDate: "2050-01-01", note: "kept",
  });
  await updatePension(ctx, { id: made.id, change: { currentValue: 19_000, valueDate: "2026-06-30" } });
  const stored = (await scope.store.pensions.find(made.id))!;
  assert.equal(stored.currentValue, 19_000);
  assert.equal(stored.valueDate, "2026-06-30");
  assert.equal(stored.name, "Policy");
  assert.equal(stored.monthlyContribution, 250);
  assert.equal(stored.projectedValue, 90_000);
  assert.equal(stored.retirementDate, "2050-01-01");
  assert.equal(stored.note, "kept");
});

test("a pension recorded before the date column cannot be re-saved without one", async () => {
  const { scope, ctx } = await fresh();
  const id = randomUUID();
  await scope.store.pensions.upsert({ id, name: "Old", currentValue: 5 });
  await assert.rejects(() => updatePension(ctx, { id, change: { currentValue: 6 } }), OperationRefused);
  await updatePension(ctx, { id, change: { valueDate: "2026-01-01" } });
  assert.equal((await scope.store.pensions.find(id))!.valueDate, "2026-01-01");
});

test("removing a pension removes it, and nothing else", async () => {
  const { ctx } = await fresh();
  const a = await createPension(ctx, draft);
  const b = await createPension(ctx, { ...draft, name: "Other" });
  await deletePension(ctx, { id: a.id });
  const ids = (await getNetWorth(ctx, undefined)).data.pensions.map((p) => p.id);
  assert.deepEqual(ids, [b.id]);
});

test("another reader's pension is indistinguishable from one that does not exist", async () => {
  const mine = await fresh();
  const theirs = await fresh();
  const made = await createPension(theirs.ctx, draft);
  await assert.rejects(() => updatePension(mine.ctx, { id: made.id, change: { currentValue: 1 } }), OperationNotFound);
  await assert.rejects(() => deletePension(mine.ctx, { id: made.id }), OperationNotFound);
  assert.equal((await theirs.scope.store.pensions.find(made.id))!.currentValue, 18_000);
});
