import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { baseline, type SourceSync } from "@/lib/baseline";
import { categoryStats, createCategory } from "@/lib/categories";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   AN AVERAGE DIVIDES BY THE MONTHS A SOURCE REACHES, NOT BY THE CALENDAR.

   FOUND IN REVIEW. Two averages still counted months nothing was imported for.

   ONE, THE TYPICAL MONTH'S FALLBACK. When no closed month had income the typical
   month is built from every closed month, and that list included a month no bank
   reaches whose only content was a broker's €40 dividend: rent in the covered
   month and nothing in the other read as half the rent.

   TWO, THE BUDGET'S TYPICAL FIGURE. It counted every calendar month from the
   family's first spend to the last closed one, so one annual bill in January and
   four months of no bank data read as a fifth of it, every month. The covered
   months are the same ones Cashflow and the Overview already average over
   (`Period.noSpendingData`, `src/db/rollup.ts`), and a parent and its children
   still share ONE family start so the parent is never below its children.

   Invented figures.
--------------------------------------------------------------------------- */

const at = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;
const healthy: SourceSync[] = [{ sourceId: "kraken", name: "Kraken", lastSyncedAt: at("2026-10-03"), failing: false }];

const month = (id: string, netIncome: number, fixed: number, noSpendingData = false): Period => ({
  id, label: id, coverage: "partial", netIncome, derived: false, ...(noSpendingData ? { noSpendingData } : {}),
  lines: [{ category: "Rent", amount: fixed, bucket: "fixed" }],
} as Period);

test("THE TYPICAL MONTH'S FALLBACK IS MADE OF COVERED MONTHS ONLY", () => {
  /* No closed month has income that a bank backs: the only income sits in a month nothing reaches. */
  const b = baseline([month("2026-09", 0, 800), month("2026-08", 40, 0, true)], { today: "2026-10-03", sources: healthy });
  assert.deepEqual(b.months, ["2026-09"], "a month no bank reaches was part of the typical month");
  assert.equal(b.metrics?.fixed, 800, "rent in the one covered month was halved by a month of no data");
});

test("WITH NO COVERED MONTH AT ALL THERE IS NO TYPICAL MONTH, and the gap stays counted", () => {
  const b = baseline([month("2026-09", 40, 0, true), month("2026-08", 40, 0, true)], { today: "2026-10-03", sources: healthy });
  assert.deepEqual(b.months, []);
  assert.equal(b.metrics, undefined, "a typical month was invented from months with no spending data");
  assert.equal(b.year?.uncoveredMonths, 2);
});

/* --------------------------------- Budget --------------------------------- */

async function budgetWorld() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cd-${randomUUID()}@example.invalid` });
  const bank = (await scope.store.accounts.create({
    sourceKey: `cd-bank-${randomUUID()}`, name: "Current", institution: "ing", kind: "checking", currency: "EUR",
  })).id;
  let seq = 0;
  const spend = (date: string, amount: number, categoryId: string) => scope.store.transactions.create({
    accountId: bank, date, amount: -amount, currency: "EUR", description: `spend ${seq}`,
    counterparty: `spend ${seq}`, externalId: `cd-${seq++}`, categoryId,
  });
  return { scope, spend };
}

test("THE BUDGET'S TYPICAL MONTH DIVIDES BY THE MONTHS THE BANK REACHES", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-15T00:00:00Z") });
  const { scope, spend } = await budgetWorld();
  const insurance = await createCategory(scope, "Insurance", "fixed");
  const groceries = await createCategory(scope, "Groceries", "variable");
  /* One annual bill in January; the bank's rows run to March and stop, with no connection to bring more. */
  await spend("2026-01-05", 600, insurance.id);
  await spend("2026-02-05", 50, groceries.id);
  await spend("2026-03-05", 50, groceries.id);

  const stat = (await categoryStats(scope)).find((c) => c.categoryId === insurance.id)!;
  assert.equal(stat.months, 3, "January to March; April to August are months with no bank data");
  assert.equal(stat.typical, 200, "a bill spread over five months nothing was imported for");
});

test("A PARENT AND ITS CHILD SHARE ONE FAMILY START AND ONE COVERED-MONTH COUNT", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-15T00:00:00Z") });
  const { scope, spend } = await budgetWorld();
  const home = await createCategory(scope, "Home", "fixed");
  const repairs = await createCategory(scope, "Repairs", "fixed", home.id);
  const groceries = await createCategory(scope, "Groceries", "variable");
  await spend("2026-01-05", 600, repairs.id);
  await spend("2026-02-05", 100, home.id);
  await spend("2026-03-05", 50, groceries.id);

  const stats = await categoryStats(scope);
  const parent = stats.find((c) => c.categoryId === home.id)!;
  const child = stats.find((c) => c.categoryId === repairs.id)!;
  assert.equal(parent.months, 3);
  assert.equal(child.months, parent.months, "a child counted a different number of months than its parent");
  assert.ok(parent.typical >= child.typical, "the parent's average fell below its child's");
  assert.equal(parent.typical, 233.33, "600 + 100 over the three covered months");
});
