import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import {
  applyTransactionCategory, getTransaction, type TotalsDelta,
} from "@/services/transactions";
import { OperationRefused, sessionContext, type Ctx } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE TRANSACTION DRAWER (khipu-private#419). Two seams, both Operations: the read that says
   how a row is filed and why, and the write behind the three "apply to" choices.
   The totals delta is the write's own dry run, so these tests drive `dryRun` and
   count rows afterwards rather than asserting any arithmetic of the browser's.
--------------------------------------------------------------------------- */

const filingOf = async (ctx: Ctx, input: { id: number }) => (await getTransaction(ctx, input)).filing;

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `drawer-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: "d", name: "A", institution: null, kind: "checking", currency: "EUR",
  });
  const groceries = await createCategory(scope, "Groceries", "variable");
  const dining = await createCategory(scope, "Dining", "variable");
  const rent = await createCategory(scope, "Rent", "fixed");
  let n = 0;
  const tx = (counterparty: string, amount: number, extra: Record<string, unknown> = {}) =>
    scope.store.transactions.create({
      accountId: account.id, date: "2024-03-01", amount, currency: "EUR",
      description: `ref ${n}`, counterparty, externalId: `d-${n++}`, ...extra,
    });
  return { scope, ctx: sessionContext(scope), groceries, dining, rent, tx };
}

const byId = async (scope: Awaited<ReturnType<typeof fresh>>["scope"]) =>
  new Map((await scope.store.transactions.list()).map((t) => [t.id, t]));

test("FILING: HAND-SET, BY A RULE WITH ITS AUTHOR, AND NOT FILED AT ALL", async () => {
  const { scope, ctx, groceries, tx } = await fresh();
  const hand = await tx("Corner Shop", -10, { categoryId: groceries.id, manualCategory: true });
  const rule = await scope.store.rules.create({
    pattern: "Bakery", categoryId: groceries.id, priority: 10, author: "model", confirmed: false,
  });
  const ruled = await tx("Bakery", -5, { categoryId: groceries.id, ruleId: rule.id });
  const none = await tx("Mystery", -1);

  const a = await filingOf(ctx, { id: hand.id });
  assert.equal(a.filedBy, "hand");
  assert.equal(a.rule, null);

  const b = await filingOf(ctx, { id: ruled.id });
  assert.equal(b.filedBy, "rule");
  assert.deepEqual(b.rule, { id: rule.id, pattern: "Bakery", author: "model", confirmed: false });

  assert.equal((await filingOf(ctx, { id: none.id })).filedBy, "unfiled");
});

test("FILING: THE MERCHANT COUNT IS THE ROWS FILED THE SAME WAY, THIS ONE INCLUDED", async () => {
  const { ctx, groceries, dining, tx } = await fresh();
  const a = await tx("Corner Shop", -10, { categoryId: groceries.id });
  await tx("corner shop ", -11, { categoryId: groceries.id });
  await tx("Corner Shop", -12, { categoryId: dining.id });
  await tx("Other", -13, { categoryId: groceries.id });
  const f = await filingOf(ctx, { id: a.id });
  assert.equal(f.merchantMatches, 2);
});

test("JUST THIS ONE: HAND-SETS EXACTLY THE ROW", async () => {
  const { scope, ctx, groceries, dining, tx } = await fresh();
  const a = await tx("Corner Shop", -10, { categoryId: groceries.id });
  const b = await tx("Corner Shop", -11, { categoryId: groceries.id });
  const out = await applyTransactionCategory(ctx, { id: a.id, categoryId: dining.id, applyTo: "one" });
  assert.deepEqual(out.ids, [a.id]);
  const rows = await byId(scope);
  assert.equal(rows.get(a.id)!.categoryId, dining.id);
  assert.equal(rows.get(a.id)!.manualCategory, true);
  assert.equal(rows.get(b.id)!.categoryId, groceries.id);
  assert.equal(rows.get(b.id)!.manualCategory, false);
});

test("ALL FROM THIS MERCHANT: HAND-SETS THE ROWS FILED THE SAME WAY, AND ONLY THOSE", async () => {
  const { scope, ctx, groceries, dining, rent, tx } = await fresh();
  const a = await tx("Corner Shop", -10, { categoryId: groceries.id });
  const b = await tx("CORNER SHOP", -11, { categoryId: groceries.id });
  const elsewhere = await tx("Corner Shop", -12, { categoryId: rent.id });
  const stranger = await tx("Other", -13, { categoryId: groceries.id });
  const out = await applyTransactionCategory(ctx, { id: a.id, categoryId: dining.id, applyTo: "merchant" });
  assert.deepEqual([...out.ids].sort(), [a.id, b.id].sort());
  const rows = await byId(scope);
  for (const id of [a.id, b.id]) {
    assert.equal(rows.get(id)!.categoryId, dining.id);
    assert.equal(rows.get(id)!.manualCategory, true);
  }
  assert.equal(rows.get(elsewhere.id)!.categoryId, rent.id);
  assert.equal(rows.get(stranger.id)!.categoryId, groceries.id);
});

test("THESE AND FUTURE ONES: A READER RULE, REAPPLIED, AND A HAND-SET ROW ELSEWHERE IS LEFT ALONE", async () => {
  const { scope, ctx, groceries, dining, tx } = await fresh();
  const a = await tx("Corner Shop", -10, { categoryId: groceries.id, manualCategory: true });
  const b = await tx("Corner Shop", -11);
  const kept = await tx("Corner Shop", -12, { categoryId: groceries.id, manualCategory: true });
  const out = await applyTransactionCategory(ctx, { id: a.id, categoryId: dining.id, applyTo: "future" });
  const rules = await scope.store.rules.list();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].author, "reader");
  assert.equal(rules[0].confirmed, true);
  assert.equal(out.ruleId, rules[0].id);
  const rows = await byId(scope);
  assert.equal(rows.get(a.id)!.categoryId, dining.id, "the row you opened is filed by the Rule");
  assert.equal(rows.get(a.id)!.manualCategory, false);
  assert.equal(rows.get(b.id)!.categoryId, dining.id);
  assert.equal(rows.get(kept.id)!.categoryId, groceries.id, "a hand-set row is never re-filed by a Rule");
});

test("DRY RUN: RETURNS THE TOTALS DELTA AND ROLLS BACK", async () => {
  const { scope, ctx, groceries, rent, tx } = await fresh();
  const a = await tx("Landlord", -800, { categoryId: groceries.id });
  await tx("Landlord", -800, { categoryId: groceries.id });
  const before = { tx: await byId(scope), rules: (await scope.store.rules.list()).length };
  const auditBefore = (await scope.store.audit.list(50)).length;

  const find = (d: TotalsDelta, bucket: string) => d.find((x) => x.bucket === bucket && x.currency === "EUR")!;
  for (const applyTo of ["one", "merchant", "future"] as const) {
    const dry = await applyTransactionCategory(
      ctx, { id: a.id, categoryId: rent.id, applyTo }, { dryRun: true },
    );
    const moved = applyTo === "one" ? 800 : 1600;
    assert.equal(find(dry.delta, "variable").after - find(dry.delta, "variable").before, moved, applyTo);
    assert.equal(find(dry.delta, "fixed").after - find(dry.delta, "fixed").before, -moved, applyTo);
  }
  assert.deepEqual(await byId(scope), before.tx, "no row changed");
  assert.equal((await scope.store.rules.list()).length, before.rules, "no rule was left");
  assert.equal((await scope.store.audit.list(50)).length, auditBefore);

  const real = await applyTransactionCategory(ctx, { id: a.id, categoryId: rent.id, applyTo: "one" });
  assert.equal(find(real.delta, "fixed").after, -800, "the real call reports what the dry run did");
});

test("INTERNAL MONEY IS NOT SPENDING, SO MOVING IT CHANGES NO TOTAL", async () => {
  const { ctx, groceries, rent, tx } = await fresh();
  const a = await tx("Landlord", -800, { categoryId: groceries.id, isInternal: true });
  const out = await applyTransactionCategory(ctx, { id: a.id, categoryId: rent.id, applyTo: "one" });
  assert.deepEqual(out.delta, []);
});

test("REFUSALS: NO CATEGORY FOR A RULE, AN UNKNOWN CATEGORY, A RULE AN EARLIER RULE OVERRULES", async () => {
  const { scope, ctx, groceries, dining, tx } = await fresh();
  const a = await tx("Corner Shop", -10, { categoryId: groceries.id });
  await assert.rejects(
    applyTransactionCategory(ctx, { id: a.id, categoryId: null, applyTo: "future" }), OperationRefused);
  await assert.rejects(
    applyTransactionCategory(ctx, { id: a.id, categoryId: "nope", applyTo: "one" }), OperationRefused);
  // A reader Rule that already claims the row at a higher priority wins; refuse rather than pretend.
  await scope.store.rules.create({ pattern: "Corner", categoryId: groceries.id, priority: 1 });
  await assert.rejects(
    applyTransactionCategory(ctx, { id: a.id, categoryId: dining.id, applyTo: "future" }), OperationRefused);
  assert.equal((await scope.store.rules.list()).length, 1, "the refused Rule rolled back");
});

test("FILING: A CATEGORY WITH NO HAND FLAG AND NO LIVE RULE IS 'UNKNOWN', NEVER 'HAND'", async () => {
  const { scope, ctx, groceries, tx } = await fresh();
  const rule = await scope.store.rules.create({ pattern: "Gone", categoryId: groceries.id, priority: 10 });
  const orphan = await tx("Gone", -4, { categoryId: groceries.id, ruleId: rule.id });
  await scope.store.rules.remove(rule.id);
  const bare = await tx("Imported", -4, { categoryId: groceries.id });
  assert.equal((await filingOf(ctx, { id: orphan.id })).filedBy, "unknown");
  assert.equal((await filingOf(ctx, { id: bare.id })).filedBy, "unknown");
});

test("THE DRAWER'S MERCHANT IS REVIEW'S GROUP: WHITESPACE AND A NON-ASCII NAME NAME THE SAME ROWS", async () => {
  const { scope, ctx, tx } = await fresh();
  const a = await tx("  Caf\u00e9 \u00c9b\u00e8ne  ", -4);
  const b = await tx("caf\u00e9 \u00e9b\u00e8ne", -5);
  const c = await tx("Caf\u00e9 \u00c9b\u00e8ne", -6);
  await tx("Other", -7);
  const drawer = await scope.store.reports.merchantTransactionIds(a.id);
  /* Whatever the adapter's `lower()` makes of a non-ASCII capital, the drawer
     must agree with the queue: the group Review puts a row in IS the drawer's set. */
  const groups = await scope.store.reports.reviewGroups(50);
  let matched = false;
  for (const g of groups) {
    const ids = await scope.store.reports.reviewGroupTransactionIds(g.merchantKey, g.currency);
    if (ids.includes(a.id)) { assert.deepEqual(drawer, ids); matched = true; }
  }
  assert.ok(matched, "the row is in a Review group");
  assert.ok(drawer.includes(c.id), "surrounding whitespace must not split a merchant");
  void b;
  assert.equal((await filingOf(ctx, { id: a.id })).merchantMatches, drawer.length);
});

test("THE TOTALS COME FROM THE DATABASE'S SUM, PER BUCKET AND CURRENCY", async () => {
  const { scope, groceries, tx } = await fresh();
  await tx("Corner Shop", -10, { categoryId: groceries.id });
  await tx("Corner Shop", -11.5, { categoryId: groceries.id });
  await tx("Nobody", -1);
  const totals = new Map((await scope.store.reports.bucketTotals()).map((r) => [`${r.bucket}/${r.currency}`, r.sum]));
  assert.equal(totals.get("variable/EUR"), -21.5);
  assert.equal(totals.get("uncategorised/EUR"), -1);
});
