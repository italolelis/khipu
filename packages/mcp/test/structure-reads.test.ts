import assert from "node:assert/strict";
import { test } from "node:test";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `list_categories`, `list_rules`, `get_rule_drift` (khipu-private#272): the structure the
   transactions are filed under. What is proved: the tree nests Subcategories under
   their parent and carries the Bucket; a top-level category's absent parent is OMITTED,
   never a null; a rule that files nothing under a category says it marks an internal
   transfer; drift is a count with a one-line summary; each refuses a token without its
   Permission, naming it.
--------------------------------------------------------------------------- */

type Mcp = Awaited<ReturnType<typeof startMcp>>;

async function seed(mcp: Mcp) {
  const food = await mcp.scope.store.categories.create({ name: "Food", slug: "food", bucket: "variable" });
  await mcp.scope.store.categories.create({ name: "Coffee", slug: "coffee", bucket: "variable", parentId: food.id });
  await mcp.scope.store.rules.create({ pattern: "coffee", categoryId: food.id, priority: 10 });
  await mcp.scope.store.rules.create({ pattern: "/^trade\\b/i", matchField: "description", marksInternal: true, priority: 1 });
  return food;
}

test("THE CATEGORY TREE NESTS SUBCATEGORIES AND CARRIES THE BUCKET, WITH NO NULL PARENT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.categories.read"] });
  try {
    const food = await seed(mcp);
    const r = await mcp.callTool("list_categories");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as {
      items: Array<{ id: string; name: string; bucket: string; parent_id?: string; subcategories: Array<{ name: string; bucket: string; parent_id?: string }> }>;
    };
    const top = s.items.find((c) => c.name === "Food")!;
    assert.equal(top.bucket, "variable");
    assert.ok(!("parent_id" in top), "a top-level category has no parent_id field");
    assert.deepEqual(top.subcategories.map((c) => [c.name, c.bucket]), [["Coffee", "variable"]]);
    assert.equal(top.subcategories[0]!.parent_id, String(food.id));
    assert.ok(!textOf(r).includes("\n"));
    assert.match(textOf(r), /\b1 top-level\b/);
  } finally { await mcp.close(); }
});

test("THE RULES ARE LISTED IN APPLICATION ORDER, AND AN INTERNAL-TRANSFER RULE HAS NO NULL CATEGORY", async () => {
  const mcp = await startMcp({ permissions: ["khipu.rules.read"] });
  try {
    await seed(mcp);
    const r = await mcp.callTool("list_rules");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { items: Array<{ priority: number; marks_internal: boolean; category_id?: string }> };
    assert.deepEqual(s.items.map((x) => x.priority), [1, 10]);
    assert.equal(s.items[0]!.marks_internal, true);
    assert.ok(!("category_id" in s.items[0]!));
    assert.match(textOf(r), /2 rules/);
  } finally { await mcp.close(); }
});

test("RULE DRIFT IS A COUNT OF WHAT THE RULESET WOULD RE-FILE", async () => {
  const mcp = await startMcp({ permissions: ["khipu.rules.read"] });
  try {
    const r = await mcp.callTool("get_rule_drift");
    assert.notEqual(r.isError, true, textOf(r));
    assert.deepEqual(r.structuredContent, { drift: 0 });
    assert.match(textOf(r), /0 transactions/);
    assert.ok(!textOf(r).includes("\n"));
  } finally { await mcp.close(); }
});

test("EACH REFUSES A TOKEN WITHOUT ITS PERMISSION, NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const cases: Array<[string, string]> = [
      ["list_categories", "khipu\\.categories\\.read"], ["list_rules", "khipu\\.rules\\.read"], ["get_rule_drift", "khipu\\.rules\\.read"],
    ];
    for (const [tool, permission] of cases) {
      const r = await mcp.callTool(tool);
      assert.equal(r.isError, true, tool);
      assert.match(textOf(r), new RegExp(permission), tool);
    }
  } finally { await mcp.close(); }
});
