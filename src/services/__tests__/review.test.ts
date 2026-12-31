import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { reapplyRules } from "@/lib/rules";
import { sessionContext } from "@/services/operation";
import { getNeedsReview, settleReviewGroup } from "@/services/review";

/* ---------------------------------------------------------------------------
   NEEDS REVIEW (khipu-private#414). The queue is the uncategorised Transactions grouped by
   merchant. The properties: the groups describe the same set the tab count
   does (never a window), a group is per user, a "just these" settle files
   exactly the group and writes no Rule, and "these and future ones" writes a
   reader Rule that files a later import from the same merchant.
--------------------------------------------------------------------------- */

async function world() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rev-${scope.userId}@example.invalid` });
  const acct = (await scope.store.accounts.create({
    sourceKey: "r-a", name: "A", institution: null, kind: "checking", currency: "EUR",
  })).id;
  let n = 0;
  const add = (over: Partial<{
    date: string; amount: number; currency: string; description: string;
    counterparty: string | null; categoryId: string | null;
  }>) =>
    scope.store.transactions.create({
      accountId: acct, date: "2024-03-01", amount: -10, currency: "EUR",
      description: "ref", counterparty: null, externalId: `r-${n++}`, categoryId: null, ...over,
    });
  return { scope, ctx: sessionContext(scope), acct, add };
}

test("groups are per merchant with count, span and total, biggest queue first", async () => {
  const { ctx, add } = await world();
  await add({ counterparty: "Lidl", date: "2024-03-01", amount: -10 });
  await add({ counterparty: " LIDL ", date: "2024-03-09", amount: -5.5 });
  await add({ counterparty: null, description: "Kiosk", date: "2024-02-01", amount: -3 });
  const out = await getNeedsReview(ctx, {});
  assert.equal(out.rowCount, 3);
  assert.equal(out.groupCount, 2);
  const [lidl, kiosk] = out.groups;
  assert.equal(lidl!.count, 2);
  assert.equal(lidl!.first, "2024-03-01");
  assert.equal(lidl!.last, "2024-03-09");
  assert.equal(lidl!.total, -15.5);
  assert.equal(kiosk!.merchant, "Kiosk", "no counterparty falls back to the description");
});

test("zero is a number, and a filed row is not in the queue", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Food ${randomUUID()}`, "variable");
  await add({ counterparty: "Filed", categoryId: cat.id });
  const empty = await getNeedsReview(ctx, {});
  assert.deepEqual([empty.rowCount, empty.groupCount, empty.groups.length], [0, 0, 0]);
});

test("currencies are never summed into one group", async () => {
  const { ctx, add } = await world();
  await add({ counterparty: "Shop", amount: -10, currency: "EUR" });
  await add({ counterparty: "Shop", amount: -10, currency: "USD" });
  const out = await getNeedsReview(ctx, {});
  assert.equal(out.groupCount, 2);
});

test("the queue is one reader's: another user sees none of it", async () => {
  const a = await world();
  const b = await world();
  await a.add({ counterparty: "Secret" });
  assert.equal((await getNeedsReview(b.ctx, {})).rowCount, 0);
  assert.equal((await getNeedsReview(a.ctx, {})).rowCount, 1);
});

test("the count is the whole queue even when the groups are windowed", async () => {
  const { ctx, add } = await world();
  for (let i = 0; i < 5; i++) await add({ counterparty: `M${i}` });
  const out = await getNeedsReview(ctx, { limit: 2 });
  assert.equal(out.groups.length, 2);
  assert.equal(out.groupCount, 5);
  assert.equal(out.rowCount, 5);
});

test("just these files exactly the group by hand and creates no Rule", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Food ${randomUUID()}`, "variable");
  const a1 = await add({ counterparty: "Lidl" });
  const a2 = await add({ counterparty: "lidl", date: "2024-04-01" });
  const other = await add({ counterparty: "Aldi" });
  const out = await settleReviewGroup(ctx, {
    merchantKey: "lidl", currency: "EUR", categoryId: cat.id, future: false,
  });
  assert.equal(out.filed, 2);
  assert.equal(out.ruleId, null);
  for (const id of [a1.id, a2.id]) {
    const t = await scope.store.transactions.find(id);
    assert.equal(t!.categoryId, cat.id);
    assert.equal(t!.manualCategory, true);
  }
  assert.equal((await scope.store.transactions.find(other.id))!.categoryId, null);
  assert.equal((await scope.store.rules.list()).length, 0);
  assert.equal((await getNeedsReview(ctx, {})).rowCount, 1);
});

test("these and future ones makes a reader Rule that files a later import", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Food ${randomUUID()}`, "variable");
  const a1 = await add({ counterparty: "Lidl" });
  const out = await settleReviewGroup(ctx, {
    merchantKey: "lidl", currency: "EUR", categoryId: cat.id, future: true,
  });
  assert.ok(out.ruleId !== null);
  assert.equal((await scope.store.transactions.find(a1.id))!.categoryId, cat.id);
  const [rule] = await scope.store.rules.list();
  assert.equal(rule!.author, "reader");
  assert.equal(rule!.categoryId, cat.id);
  // A later import from the same merchant is filed by the Rule, as the importer does.
  const later = await add({ counterparty: "Lidl Berlin", date: "2024-06-01" });
  await reapplyRules(scope);
  assert.equal((await scope.store.transactions.find(later.id))!.categoryId, cat.id);
});

test("settling refuses a category that is not the reader's, and an empty group", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Food ${randomUUID()}`, "variable");
  await add({ counterparty: "Lidl" });
  await assert.rejects(settleReviewGroup(ctx, {
    merchantKey: "lidl", currency: "EUR", categoryId: "nope", future: false,
  }));
  await assert.rejects(settleReviewGroup(ctx, {
    merchantKey: "ghost", currency: "EUR", categoryId: cat.id, future: false,
  }));
});

/* ---------------------------------------------------------------------------
   MODEL RULES IN REVIEW (khipu-private#418, ADR-0031). A Rule the model wrote on its own is
   unconfirmed; Review lists it with what it filed, the count includes it, and
   the reader confirms, edits or deletes it.
--------------------------------------------------------------------------- */
async function withModelRule() {
  const w = await world();
  const { createRule, confirmRule } = await import("@/services/rules");
  const cat = await createCategory(w.scope, `Coffee ${randomUUID()}`, "variable");
  await w.add({ description: "BEAN BAR 1", amount: -4 });
  await w.add({ description: "BEAN BAR 2", amount: -6 });
  const saved = await createRule(w.ctx, {
    pattern: "bean bar", categoryId: cat.id, priority: 60, marksInternal: false,
    author: "model", confirmed: false,
  });
  return { ...w, cat, rule: saved.rule, confirmRule };
}

test("an unconfirmed model Rule is in Needs review with its count and money, and in the count", async () => {
  const { ctx, rule, cat } = await withModelRule();
  const out = await getNeedsReview(ctx, {});
  assert.equal(out.modelRules.length, 1);
  const m = out.modelRules[0]!;
  assert.equal(m.ruleId, rule.id);
  assert.equal(m.pattern, "bean bar");
  assert.equal(m.categoryName, (await ctx.scope.store.categories.find(cat.id))!.name);
  assert.deepEqual(m.filed, [{ currency: "EUR", count: 2, total: -10 }]);
  assert.equal(out.rowCount, 0, "the rows are filed, so they are not uncategorised");
  assert.equal(out.reviewCount, 1);
  assert.equal((await getNeedsReview(ctx, { countOnly: true })).reviewCount, 1);
});

test("confirming a model Rule removes it from Needs review and keeps its filings", async () => {
  const { ctx, rule, confirmRule, scope } = await withModelRule();
  const r = await confirmRule(ctx, { id: rule.id });
  assert.equal(r.rule.confirmed, true);
  const out = await getNeedsReview(ctx, {});
  assert.equal(out.modelRules.length, 0);
  assert.equal(out.reviewCount, 0);
  assert.equal(await scope.store.reports.transactionsByRule(rule.id), 2);
});

test("a reader Rule never appears among model Rules", async () => {
  const { ctx } = await world();
  const { createRule } = await import("@/services/rules");
  await createRule(ctx, { pattern: "mine", categoryId: null, priority: 50, marksInternal: true });
  assert.equal((await getNeedsReview(ctx, {})).modelRules.length, 0);
});

test("deleting a model Rule leaves its Transactions uncategorised and back in the queue", async () => {
  const { ctx, rule } = await withModelRule();
  const { deleteRule } = await import("@/services/rules");
  await deleteRule(ctx, { id: rule.id });
  const out = await getNeedsReview(ctx, {});
  assert.equal(out.modelRules.length, 0);
  assert.equal(out.rowCount, 2);
  assert.equal(out.reviewCount, 2);
  assert.equal(out.groupCount, 2, "two descriptions, two merchants");
});

test("confirming a Rule that is not yours is not found", async () => {
  const a = await withModelRule();
  const b = await world();
  await assert.rejects(a.confirmRule(b.ctx, { id: a.rule.id }), /No such rule/);
});

test("'these and future ones' counts what the Rule filed in EVERY currency, not the group's one", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Cafe ${randomUUID()}`, "variable");
  await add({ counterparty: "Blue Bottle", amount: -4, currency: "EUR" });
  await add({ counterparty: "Blue Bottle", amount: -5, currency: "EUR" });
  await add({ counterparty: "Blue Bottle", amount: -6, currency: "USD" });
  const out = await settleReviewGroup(ctx, {
    merchantKey: "blue bottle", currency: "EUR", categoryId: cat.id, future: true,
  });
  assert.equal(out.filed, 3, "the Rule files the USD row too, and the message must say so");
  assert.match(out.message, /3 transactions/);
});

test("a merchant with a non-ASCII capital settles under the key the queue gave it", async () => {
  const { scope, ctx, add } = await world();
  const cat = await createCategory(scope, `Cafe ${randomUUID()}`, "variable");
  await add({ counterparty: "  \u00c9COLE du Caf\u00e9 ", amount: -4 });
  const [g] = (await getNeedsReview(ctx, {})).groups;
  const out = await settleReviewGroup(ctx, {
    merchantKey: g!.merchantKey, currency: g!.currency, categoryId: cat.id, future: false,
  });
  assert.equal(out.filed, 1);
});

test("the categories offered first are the ones this reader files most, and only their own", async () => {
  const { scope, ctx, add } = await world();
  const [food, rent] = await Promise.all(["variable", "fixed"].map((bucket) =>
    createCategory(scope, `Usual ${bucket} ${randomUUID()}`, bucket as "variable")));
  await add({ counterparty: "Landlord", categoryId: rent!.id, date: "2024-03-09" });
  await add({ counterparty: "Lidl", categoryId: food!.id, date: "2024-03-02" });
  await add({ counterparty: "Aldi", categoryId: food!.id, date: "2024-03-01" });
  await add({ counterparty: "Unknown", date: "2024-03-10" });
  assert.deepEqual((await getNeedsReview(ctx, {})).usual, [food!.id, rent!.id]);

  const other = await world();
  await other.add({ counterparty: "Unknown" });
  assert.deepEqual((await getNeedsReview(other.ctx, {})).usual, [], "nothing filed yet, so nothing is usual");
});
