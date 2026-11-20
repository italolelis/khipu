import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetSummary, createCategory, listCategories } from "@/lib/categories";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   THE FILING AND PLANNING WRITE TOOLS (khipu-private#274), table-driven over the mechanism that
   write-tools.test.ts pins once (handles, expiry, tokens). Per tool: a preview leaves the
   store AND the audit log exactly as they were; a confirm commits once, the audit row
   names the token and the Operation, and a second confirm of the same handle writes
   nothing more. The deletes are checked for what their PREVIEW says would go. One 403
   case per Permission. Invented values only.
--------------------------------------------------------------------------- */

const PERMISSIONS: Parameters<typeof startMcp>[0] = {
  permissions: [
    "khipu.transactions.write", "khipu.categories.write", "khipu.rules.write",
    "khipu.budgets.write", "khipu.goals.write", "khipu.read",
  ],
};

type Seed = Awaited<ReturnType<typeof seed>>;

async function seed(mcp: McpHarness) {
  const { scope } = mcp;
  const u = scope.userId;
  const account = (await scope.store.accounts.create({
    sourceKey: `manual-p-${u}`, name: "Main", institution: null, kind: "checking", currency: "EUR",
  })).id;
  const savings = (await scope.store.accounts.create({
    sourceKey: `manual-s-${u}`, name: "Rainy day", institution: null, kind: "savings", currency: "EUR",
  })).id;
  const food = (await createCategory(scope, `Food ${u}`, "variable")).id;
  const fun = (await createCategory(scope, `Fun ${u}`, "variable")).id;
  const spare = (await createCategory(scope, `Spare ${u}`, "variable")).id;
  const tx = (await scope.store.transactions.create({
    accountId: account, date: "2024-05-01", amount: -100, currency: "EUR",
    description: "SUPERMARKT 42", counterparty: "Supermarkt", externalId: "p-1",
  })).id;
  await scope.store.transactions.create({
    accountId: account, date: "2024-05-09", amount: -20, currency: "EUR",
    description: "CINEMA 7", counterparty: "Cinema", externalId: "p-2",
  });
  const rule = (await scope.store.rules.create({ pattern: "supermarkt", categoryId: food })).id;
  await scope.store.budgets.set(spare, 50);
  const goal = (await scope.store.goals.create({ name: "Holiday", target: 1000 })).id;
  return { account, savings, food, fun, spare, tx, rule, goal };
}

/** Everything a write here could touch, as one string to compare before and after. */
async function snapshot(mcp: McpHarness, s: Seed) {
  const { scope } = mcp;
  return JSON.stringify({
    txs: await scope.store.transactions.find(s.tx),
    splits: await scope.store.splits.list(s.tx),
    rules: await scope.store.rules.list(),
    goals: await scope.store.goals.list(),
    funding: await scope.store.goals.funding(),
    categories: await listCategories(scope),
    budgets: await budgetSummary(scope),
  });
}

const changes = async (mcp: McpHarness) => (await mcp.scope.store.audit.list(100)).filter((r) => r.actor === "PAT");

type Case = {
  tool: string;
  operation: string;
  args: (s: Seed) => Record<string, unknown>;
};

const CASES: Case[] = [
  { tool: "update_transaction", operation: "updateTransaction", args: (s) => ({ transaction_id: s.tx, is_internal: true }) },
  {
    tool: "split_transaction", operation: "replaceTransactionSplits",
    args: (s) => ({ transaction_id: s.tx, parts: [{ category_id: s.food, amount: -60 }, { category_id: s.fun, amount: -40, note: "popcorn" }] }),
  },
  { tool: "create_category", operation: "createCategory", args: () => ({ name: "Pets", bucket: "variable" }) },
  { tool: "update_category", operation: "updateCategory", args: (s) => ({ category_id: s.fun, name: "Leisure", bucket: "fixed" }) },
  { tool: "merge_categories", operation: "mergeCategories", args: (s) => ({ from_ids: [s.fun], into_id: s.food }) },
  { tool: "update_rule", operation: "updateRule", args: (s) => ({ rule_id: s.rule, category_id: s.fun, priority: 5 }) },
  { tool: "delete_rule", operation: "deleteRule", args: (s) => ({ rule_id: s.rule }) },
  { tool: "reapply_rules", operation: "reapplyRules", args: () => ({}) },
  { tool: "set_budget", operation: "setBudget", args: (s) => ({ category_id: s.food, monthly: 200 }) },
  { tool: "clear_budget", operation: "clearBudget", args: (s) => ({ category_id: s.spare }) },
  { tool: "create_goal", operation: "createGoal", args: (s) => ({ name: "Bike", target: 500, target_date: "2030-01-01", funded_by: [s.savings] }) },
  { tool: "update_goal", operation: "updateGoal", args: (s) => ({ goal_id: s.goal, target: 1500, name: "Big holiday" }) },
  { tool: "delete_goal", operation: "deleteGoal", args: (s) => ({ goal_id: s.goal }) },
];

type Written = { status: string; confirmation?: string; result: Record<string, unknown> };
const written = (r: Awaited<ReturnType<McpHarness["callTool"]>>) => r.structuredContent as Written;

for (const c of CASES) {
  test(`${c.tool}: A PREVIEW CHANGES NOTHING, A CONFIRM COMMITS ONCE UNDER THE TOKEN, A SECOND CONFIRM WRITES NOTHING MORE`, async () => {
    const mcp = await startMcp(PERMISSIONS);
    try {
      const s = await seed(mcp);
      const args = c.args(s);
      const before = await snapshot(mcp, s);
      const auditBefore = (await changes(mcp)).length;

      const p = await mcp.callTool(c.tool, args);
      assert.notEqual(p.isError, true, textOf(p));
      assert.equal(written(p).status, "PREVIEW");
      assert.ok(written(p).confirmation);
      assert.match(textOf(p), /nothing changed/);
      assert.equal(await snapshot(mcp, s), before, "the preview left the store untouched");
      assert.equal((await changes(mcp)).length, auditBefore, "the preview left the audit log untouched");

      const done = await mcp.callTool(c.tool, { ...args, confirm: written(p).confirmation });
      assert.notEqual(done.isError, true, textOf(done));
      assert.equal(written(done).status, "COMMITTED");
      assert.notEqual(await snapshot(mcp, s), before, "the confirm changed the store");
      const rows = (await changes(mcp)).filter((r) => r.operation === c.operation);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actorId, mcp.tokenId);

      const after = await snapshot(mcp, s);
      const again = await mcp.callTool(c.tool, { ...args, confirm: written(p).confirmation });
      assert.notEqual(again.isError, true, textOf(again));
      assert.equal((await changes(mcp)).filter((r) => r.operation === c.operation).length, 1, "a second confirm wrote no second row");
      assert.equal(await snapshot(mcp, s), after);
    } finally { await mcp.close(); }
  });
}

test("ANNOTATIONS ARE DECIDED PER OPERATION, ALL FOUR SET", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.write", "khipu.categories.write", "khipu.rules.write", "khipu.budgets.write", "khipu.goals.write"] });
  try {
    const { tools } = await mcp.client.listTools();
    const expected: Record<string, [destructive: boolean, idempotent: boolean]> = {
      update_transaction: [false, true], split_transaction: [true, true], create_category: [false, false],
      update_category: [true, true], merge_categories: [true, false], update_rule: [true, true],
      delete_rule: [true, false], reapply_rules: [true, true], set_budget: [false, true],
      clear_budget: [true, true], create_goal: [false, false], update_goal: [false, true], delete_goal: [true, false],
    };
    for (const [name, [destructiveHint, idempotentHint]] of Object.entries(expected)) {
      const t = tools.find((x) => x.name === name);
      assert.ok(t, `${name} is listed`);
      assert.deepEqual(t.annotations, { readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: false }, name);
      assert.ok(t.outputSchema, `${name} has an outputSchema`);
      assert.match(t.description ?? "", /preview/);
    }
  } finally { await mcp.close(); }
});

test("A DELETE'S PREVIEW SAYS WHAT IT WOULD REMOVE, AND REMOVES NOTHING", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const r = await mcp.callTool("delete_rule", { rule_id: s.rule });
    const w = written(r);
    assert.equal(w.status, "PREVIEW");
    assert.deepEqual((w.result as { deleted: { id: string } }).deleted.id, String(s.rule));
    assert.equal((await mcp.scope.store.rules.list()).length, 1);

    const g = written(await mcp.callTool("delete_goal", { goal_id: s.goal }));
    assert.equal((g.result as { deleted: { id: string } }).deleted.id, s.goal);
    assert.equal((await mcp.scope.store.goals.list()).length, 1);

    const b = written(await mcp.callTool("clear_budget", { category_id: s.spare }));
    assert.equal((b.result as { deleted: { id: string } }).deleted.id, s.spare);

    const m = written(await mcp.callTool("merge_categories", { from_ids: [s.fun], into_id: null }));
    assert.equal((m.result as { deleted_not_merged: boolean }).deleted_not_merged, true);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS A 403 NAMING IT, FOR EVERY TOOL", async () => {
  const mcp = await startMcp({ permissions: ["khipu.read"], tools: unfilteredTools() });
  try {
    const s = await seed(mcp);
    const needs: Record<string, string> = {
      update_transaction: "khipu.transactions.write", split_transaction: "khipu.transactions.write",
      create_category: "khipu.categories.write", update_category: "khipu.categories.write", merge_categories: "khipu.categories.write",
      update_rule: "khipu.rules.write", delete_rule: "khipu.rules.write", reapply_rules: "khipu.rules.write",
      set_budget: "khipu.budgets.write", clear_budget: "khipu.budgets.write",
      create_goal: "khipu.goals.write", update_goal: "khipu.goals.write", delete_goal: "khipu.goals.write",
    };
    for (const c of CASES) {
      const r = await mcp.callTool(c.tool, c.args(s));
      assert.equal(r.isError, true, c.tool);
      assert.match(textOf(r), /Not permitted/);
      assert.ok(textOf(r).includes(needs[c.tool]), `${c.tool} names ${needs[c.tool]}: ${textOf(r)}`);
    }
    assert.equal((await changes(mcp)).length, 0);
  } finally { await mcp.close(); }
});
