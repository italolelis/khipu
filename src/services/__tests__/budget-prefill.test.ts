import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { getBudgets } from "@/services/budgets";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE BUDGET PREFILL (khipu-private#422), THROUGH `getBudgets`. What a reader is offered as a
   starting figure is the average of the last twelve COMPLETE months, and what is
   asserted is that RELATIONSHIP against a fixture whose figures are chosen so the
   expected value is a literal, not an amount that happens to be in a database.

   THE HONEST PART is a category with a short history: it is averaged over the
   months it has, or withheld with a reason. Padding the months before it existed
   with zeros would shrink its figure and look exactly like a measured one.
--------------------------------------------------------------------------- */

/** The `n`th complete month back, 1 being last month, as `YYYY-MM`. */
const monthsAgo = (n: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
};

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `prefill-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `prefill-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  let seq = 0;
  const spend = async (categoryId: string, ago: number, amount: number) => {
    await scope.store.transactions.create({
      accountId: account.id, date: `${monthsAgo(ago)}-10`, amount: -amount, currency: "EUR",
      description: `spend ${seq}`, externalId: `pf-${scope.userId}-${seq++}`, categoryId,
    });
  };
  return { scope, spend, ctx: sessionContext(scope) };
}

test("A FULL YEAR'S PREFILL IS THE AVERAGE OF THE TWELVE COMPLETE MONTHS", async () => {
  const { scope, spend, ctx } = await fresh();
  const rent = await createCategory(scope, "Rent", "fixed");
  // Six months of 100 and six of 200: the average is 150 whatever the order.
  for (let m = 1; m <= 12; m++) await spend(rent.id, m, m <= 6 ? 100 : 200);
  // A thirteenth month back is outside the window and must not move it.
  await spend(rent.id, 13, 10_000);

  const { prefill } = await getBudgets(ctx, undefined);
  const row = prefill.find((p) => p.categoryId === rent.id);
  assert.ok(row && "monthly" in row);
  assert.equal(row.monthly, 150);
  assert.equal(row.months, 12);
});

test("A SHORT HISTORY IS AVERAGED OVER ITS OWN MONTHS, NOT PADDED WITH ZEROS", async () => {
  const { scope, spend, ctx } = await fresh();
  const gym = await createCategory(scope, "Gym", "variable");
  for (let m = 1; m <= 5; m++) await spend(gym.id, m, 60);

  const row = (await getBudgets(ctx, undefined)).prefill.find((p) => p.categoryId === gym.id);
  assert.ok(row && "monthly" in row);
  assert.equal(row.monthly, 60, "five months of 60 average 60, not 25");
  assert.equal(row.months, 5);
});

test("A MONTH WITH NO SPEND INSIDE THE HISTORY IS A REAL ZERO", async () => {
  const { scope, spend, ctx } = await fresh();
  const taxi = await createCategory(scope, "Taxi", "variable");
  // Spent in months 6, 4 and 1 only; history opens at 6, so the span is 6 months.
  await spend(taxi.id, 6, 30);
  await spend(taxi.id, 4, 30);
  await spend(taxi.id, 1, 30);

  const row = (await getBudgets(ctx, undefined)).prefill.find((p) => p.categoryId === taxi.id);
  assert.ok(row && "monthly" in row);
  assert.equal(row.monthly, 15, "90 over a six month span");
  assert.equal(row.months, 6);
});

test("UNDER THREE MONTHS OF HISTORY IS WITHHELD, WITH THE REASON", async () => {
  const { scope, spend, ctx } = await fresh();
  const gift = await createCategory(scope, "Gifts", "variable");
  await spend(gift.id, 2, 80);
  await spend(gift.id, 1, 80);

  const row = (await getBudgets(ctx, undefined)).prefill.find((p) => p.categoryId === gift.id);
  assert.ok(row && "withheld" in row);
  assert.match(row.withheld, /2 months/);
});

test("A PARENT'S PREFILL COVERS ITS CHILDREN'S", async () => {
  const { scope, spend, ctx } = await fresh();
  const food = await createCategory(scope, "Food", "variable");
  const cafe = await createCategory(scope, "Cafe", "variable", food.id);
  const shop = await createCategory(scope, "Shop", "variable", food.id);
  for (let m = 1; m <= 12; m++) {
    await spend(cafe.id, m, 10);
    await spend(shop.id, m, 20);
    await spend(food.id, m, 1);
  }
  const { prefill } = await getBudgets(ctx, undefined);
  const monthly = (id: string) => {
    const r = prefill.find((p) => p.categoryId === id);
    assert.ok(r && "monthly" in r);
    return r.monthly;
  };
  assert.ok(monthly(food.id) >= monthly(cafe.id) + monthly(shop.id));
});

test("READING THE PREFILL WRITES NO BUDGETS", async () => {
  const { scope, spend, ctx } = await fresh();
  const rent = await createCategory(scope, "Rent", "fixed");
  for (let m = 1; m <= 12; m++) await spend(rent.id, m, 100);
  await getBudgets(ctx, undefined);
  assert.equal((await scope.store.reports.budgetLines()).length, 0);
});

test("getBudgets NEEDS transactions.read, because it returns what was spent (F-fda9143376)", async () => {
  const { scope } = await fresh();
  const { PermissionDenied } = await import("@/services/operation");
  const as = (permissions: string[]) =>
    ({ scope, actor: { kind: "PAT" as const, id: "t", permissions } }) as Parameters<typeof getBudgets>[0];
  await assert.rejects(getBudgets(as(["khipu.budgets.read"]), undefined), PermissionDenied);
  const out = await getBudgets(as(["khipu.budgets.read", "khipu.transactions.read"]), undefined);
  assert.ok(Array.isArray(out.stats));
});
