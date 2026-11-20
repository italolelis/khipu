import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { getTableColumns } from "drizzle-orm";
import { scopeFor } from "@/lib/scope";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { getNetWorth } from "@/services/net-worth";
import {
  createStateProvision, deleteStateProvision, getRetirement, updateStateProvision,
} from "@/services/goals";
import { getFinanceData } from "@/db/queries";
import * as sqliteSchema from "@/db/schema";
import * as pgSchema from "@/db/schema.pg";

/* ---------------------------------------------------------------------------
   STATE PROVISION IS INCOME ARRIVING, NEVER A BALANCE (khipu-private#63).

   The load-bearing claim is that it cannot reach net worth, and the tests here
   hold it three ways, because a rule somebody has to remember is the failure the
   ticket names: the table has no column that could hold a value; the read model
   every net-worth figure is built from does not carry it; and recording one
   moves no net-worth figure by a cent, however large.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sp-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

const draft = {
  name: "Statutory pension", amount: 1_850, period: "month" as const,
  startsOn: "2051-06-01", currency: "EUR",
};

/* A column that invites a current value is how a balance gets typed in. */
const VALUE_SHAPED = /value|balance|worth|total|capital|pot|principal|market|cost/i;

test("the table has no column that could hold a value, in either dialect", () => {
  for (const table of [sqliteSchema.stateProvisions, pgSchema.stateProvisions]) {
    const names = Object.values(getTableColumns(table)).map((c) => c.name);
    assert.deepEqual(names.filter((n) => VALUE_SHAPED.test(n)), [], names.join(", "));
  }
});

test("the read model net worth is built from does not carry state provision", async () => {
  const { ctx, scope } = await fresh();
  await createStateProvision(ctx, draft);
  const data = await getFinanceData(scope);
  const serialised = JSON.stringify(data);
  assert.ok(!/provision/i.test(Object.keys(data).join()), "FinanceData grew a provision key");
  assert.ok(!serialised.includes("Statutory pension"));
  assert.ok(!serialised.includes("1850"));
});

test("recording state provision moves no net-worth figure", async () => {
  const { ctx, scope } = await fresh();
  await scope.store.pensions.upsert({
    id: randomUUID(), name: "Policy", currentValue: 18_000, valueDate: "2026-03-31",
  });
  const before = await getNetWorth(ctx, undefined);
  const made = await createStateProvision(ctx, { ...draft, amount: 9_999_999 });
  const after = await getNetWorth(ctx, undefined);
  assert.deepEqual(after.netWorth, before.netWorth);
  assert.deepEqual(after.data, before.data);
  assert.equal(after.empty, before.empty);
  assert.equal(after.netWorth.pensions, 18_000);
  await deleteStateProvision(ctx, { id: made.id });
  assert.deepEqual((await getNetWorth(ctx, undefined)).netWorth, before.netWorth);
});

test("a reader with only state provision still has nothing recorded for net worth", async () => {
  const { ctx } = await fresh();
  await createStateProvision(ctx, draft);
  assert.equal((await getNetWorth(ctx, undefined)).empty, true);
});

test("it reads back in the Retirement data as income, apart from the pots", async () => {
  const { ctx } = await fresh();
  const made = await createStateProvision(ctx, draft);
  const r = await getRetirement(ctx, undefined);
  assert.equal(r.provision.items.length, 0);
  const row = r.stateIncome.items.find((i) => i.id === made.id)!;
  assert.equal(row.perYear, 22_200);
  assert.equal(row.startsOn, "2051-06-01");
  assert.equal(r.stateIncome.perYear, 22_200);
});

test("a yearly amount is not multiplied, and another currency with NO RATE is withheld from the total", async () => {
  const { ctx } = await fresh();
  await createStateProvision(ctx, { ...draft, amount: 12_000, period: "year" });
  await createStateProvision(ctx, { ...draft, name: "Foreign", amount: 500, currency: "QQQ" });   // no rate exists for it, whatever else seeded the table
  const r = await getRetirement(ctx, undefined);
  assert.equal(r.stateIncome.perYear, 12_000);
  assert.equal(r.stateIncome.excluded.length, 1);
  assert.match(r.stateIncome.excluded[0]!.reason, /QQQ/);
});

test("refusals: no name, a non-positive amount, a bad period, a bad start date", async () => {
  const { ctx } = await fresh();
  await assert.rejects(() => createStateProvision(ctx, { ...draft, name: " " }), OperationRefused);
  await assert.rejects(() => createStateProvision(ctx, { ...draft, amount: 0 }), OperationRefused);
  await assert.rejects(() => createStateProvision(ctx, { ...draft, amount: Number.NaN }), OperationRefused);
  await assert.rejects(() => createStateProvision(ctx, { ...draft, startsOn: "soon" }), OperationRefused);
  await assert.rejects(
    () => createStateProvision(ctx, { ...draft, period: "week" as unknown as "month" }), OperationRefused);
  assert.equal((await getRetirement(ctx, undefined)).stateIncome.items.length, 0);
});

test("an edit changes what it names and keeps the rest; remove removes only that one", async () => {
  const { scope, ctx } = await fresh();
  const a = await createStateProvision(ctx, draft);
  const b = await createStateProvision(ctx, { ...draft, name: "Other" });
  await updateStateProvision(ctx, { id: a.id, change: { amount: 2_000 } });
  const stored = (await scope.store.stateProvisions.find(a.id))!;
  assert.equal(stored.amount, 2_000);
  assert.equal(stored.period, "month");
  assert.equal(stored.startsOn, "2051-06-01");
  await deleteStateProvision(ctx, { id: a.id });
  assert.deepEqual((await getRetirement(ctx, undefined)).stateIncome.items.map((i) => i.id), [b.id]);
});

test("another reader's state provision is indistinguishable from none", async () => {
  const mine = await fresh();
  const theirs = await fresh();
  const made = await createStateProvision(theirs.ctx, draft);
  await assert.rejects(
    () => updateStateProvision(mine.ctx, { id: made.id, change: { amount: 1 } }), OperationNotFound);
  await assert.rejects(() => deleteStateProvision(mine.ctx, { id: made.id }), OperationNotFound);
  assert.equal((await mine.scope.store.stateProvisions.list()).length, 0);
});
