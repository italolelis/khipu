import assert from "node:assert/strict";
import { test } from "node:test";
import { createCategory } from "@/lib/categories";
import { EXPIRY_MS } from "../src/write";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   THE WRITE MECHANISM (khipu-private#273), proved through `categorise_transaction` and
   `create_rule`: every write tool copies this. What is pinned: a call without
   `confirm` is a dry run that leaves the store AND the audit log as they were; the
   handle commits exactly once (a second confirm replays through the API's
   Idempotency-Key, writing nothing); a handle is refused when any argument changed,
   when another token presents it, when it expired, when it was tampered with, or when
   another tool receives it; a read-only token gets the API's 403 as an isError result
   naming the Permission; and invalid arguments are an isError result, not a protocol
   fault. Invented values only.
--------------------------------------------------------------------------- */

const WRITE: Parameters<typeof startMcp>[0] = { permissions: ["khipu.transactions.write", "khipu.rules.write"] };

async function seeded(mcp: McpHarness) {
  const { scope } = mcp;
  const account = (await scope.store.accounts.create({
    sourceKey: `manual-w-${scope.userId}`, name: "Main", institution: null, kind: "checking", currency: "EUR",
  })).id;
  const food = await createCategory(scope, `Food ${scope.userId}`, "variable");
  const fun = await createCategory(scope, `Fun ${scope.userId}`, "variable");
  const tx = await scope.store.transactions.create({
    accountId: account, date: "2024-05-01", amount: -100, currency: "EUR",
    description: "SUPERMARKT 42", counterparty: "Supermarkt", externalId: "e-1",
  });
  const sibling = await scope.store.transactions.create({
    accountId: account, date: "2024-05-09", amount: -20, currency: "EUR",
    description: "SUPERMARKT 77", counterparty: "Supermarkt", externalId: "e-2",
  });
  return { tx: tx.id, sibling: sibling.id, food: food.id, fun: fun.id };
}

/** What tokens did: the audit rows minus the session's own (minting the token is one). */
const changes = async (mcp: McpHarness) => (await mcp.scope.store.audit.list(100)).filter((r) => r.actor === "PAT");
const categoryOf = async (mcp: McpHarness, id: number) => (await mcp.scope.store.transactions.find(id))?.categoryId ?? null;

type Written = {
  status: string; confirmation?: string; expires_at?: string;
  result: { category: { status: string; category_id?: string }; hand_decision?: boolean; recategorised?: number; rule_id?: number };
};
const written = (r: Awaited<ReturnType<McpHarness["callTool"]>>) => r.structuredContent as Written;

test("EVERY WRITE TOOL SETS ALL FOUR ANNOTATIONS, AS DECIDED PER OPERATION, AND TAKES AN OPTIONAL confirm", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const { tools } = await mcp.client.listTools();
    const get = (n: string) => tools.find((t) => t.name === n);
    assert.deepEqual(get("categorise_transaction")?.annotations,
      { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(get("create_rule")?.annotations,
      { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    for (const n of ["categorise_transaction", "create_rule"]) {
      const schema = get(n)?.inputSchema as { properties: Record<string, unknown>; required?: string[] };
      assert.ok("confirm" in schema.properties, `${n} takes confirm`);
      assert.ok(!(schema.required ?? []).includes("confirm"), `${n}: confirm is optional`);
      assert.match(get(n)?.description ?? "", /confirm/);
    }
  } finally { await mcp.close(); }
});

test("INVALID ARGUMENTS ARE AN isError RESULT, NOT A PROTOCOL ERROR", async () => {
  const mcp = await startMcp(WRITE);
  try {
    for (const args of [{}, { transaction_id: "abc", category_id: "x" }, { transaction_id: 1 }, { transaction_id: -3, category_id: null }]) {
      const r = await mcp.callTool("categorise_transaction", args);
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.match(textOf(r), /transaction_id|category_id/);
    }
    assert.deepEqual(mcp.requests, ["GET /api/token"]);
  } finally { await mcp.close(); }
});

test("A DRY RUN CHANGES NOTHING AND LOGS NOTHING, AND HANDS BACK A PREVIEW WITH A HANDLE", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const s = await seeded(mcp);
    const before = (await changes(mcp)).length;
    const r = await mcp.callTool("categorise_transaction", { transaction_id: s.tx, category_id: s.food });
    assert.notEqual(r.isError, true, textOf(r));
    const w = written(r);
    assert.equal(w.status, "PREVIEW");
    assert.deepEqual(w.result.category, { status: "SET", category_id: s.food });
    assert.ok(w.confirmation && w.expires_at);
    assert.match(textOf(r), /confirm/);
    assert.ok(!textOf(r).includes("\n"), "one line");
    assert.equal(await categoryOf(mcp, s.tx), null, "the store is untouched");
    assert.equal((await changes(mcp)).length, before, "the audit log is untouched");
    assert.deepEqual(mcp.requests, ["GET /api/token", "PATCH /api/transactions/" + s.tx]);
  } finally { await mcp.close(); }
});

test("CONFIRMING COMMITS ONCE AND THE AUDIT ROW NAMES THE TOKEN; CONFIRMING AGAIN WRITES NOTHING MORE", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const s = await seeded(mcp);
    const args = { transaction_id: s.tx, category_id: s.food };
    const confirmation = written(await mcp.callTool("categorise_transaction", args)).confirmation;

    const done = await mcp.callTool("categorise_transaction", { ...args, confirm: confirmation });
    assert.notEqual(done.isError, true, textOf(done));
    assert.equal(written(done).status, "COMMITTED");
    assert.equal(written(done).result.hand_decision, true);
    assert.equal(written(done).confirmation, undefined);
    assert.equal(await categoryOf(mcp, s.tx), s.food);
    const rows = await changes(mcp);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].actorId, rows[0].operation, rows[0].target],
      [mcp.tokenId, "updateTransaction", `transaction:${s.tx}`]);

    // Re-confirm the same handle: same Idempotency-Key, so the API replays. No second row.
    const again = await mcp.callTool("categorise_transaction", { ...args, confirm: confirmation });
    assert.notEqual(again.isError, true, textOf(again));
    assert.equal(written(again).status, "COMMITTED");
    assert.equal((await changes(mcp)).length, 1, "a second confirm wrote nothing");
    assert.equal(await categoryOf(mcp, s.tx), s.food);
  } finally { await mcp.close(); }
});

test("A HANDLE IS REFUSED WHEN AN ARGUMENT CHANGED, ANOTHER TOOL GETS IT, IT IS TAMPERED WITH OR IT EXPIRED", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const s = await seeded(mcp);
    const args = { transaction_id: s.tx, category_id: s.food };
    const h = written(await mcp.callTool("categorise_transaction", args)).confirmation!;
    const refused = async (name: string, a: Record<string, unknown>, why: RegExp) => {
      const r = await mcp.callTool(name, a);
      assert.equal(r.isError, true, textOf(r));
      assert.match(textOf(r), why);
      assert.match(textOf(r), /nothing was written/);
    };

    await refused("categorise_transaction", { ...args, category_id: s.fun, confirm: h }, /differ/);
    await refused("categorise_transaction", { ...args, transaction_id: s.sibling, confirm: h }, /differ/);
    await refused("create_rule", { pattern: "x", category_id: s.food, confirm: h }, /belongs to categorise_transaction/);
    const [body, mac] = h.split(".");
    const flipped = `${body}.${mac.slice(0, -2)}${mac.endsWith("AA") ? "BB" : "AA"}`;
    await refused("categorise_transaction", { ...args, confirm: flipped }, /altered/);
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), exp: 9e15 })).toString("base64url");
    await refused("categorise_transaction", { ...args, confirm: `${forged}.${mac}` }, /altered/);
    await refused("categorise_transaction", { ...args, confirm: "garbage" }, /not one this tool issued/);

    mcp.advance(EXPIRY_MS + 1000);
    await refused("categorise_transaction", { ...args, confirm: h }, /expired/);

    assert.equal(await categoryOf(mcp, s.tx), null, "no refusal wrote anything");
    assert.equal((await changes(mcp)).length, 0);
  } finally { await mcp.close(); }
});

test("A HANDLE FROM ANOTHER TOKEN IS REFUSED, EVEN FOR THE SAME OWNER", async () => {
  const a = await startMcp(WRITE);
  const b = await startMcp({ ...WRITE, scope: a.scope });
  try {
    const s = await seeded(a);
    const args = { transaction_id: s.tx, category_id: s.food };
    const h = written(await a.callTool("categorise_transaction", args)).confirmation;
    const r = await b.callTool("categorise_transaction", { ...args, confirm: h });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /not issued to this token/);
    assert.equal(await categoryOf(a, s.tx), null);
  } finally { await a.close(); await b.close(); }
});

test("A READ-ONLY TOKEN GETS THE API'S 403 AS AN isError RESULT NAMING THE PERMISSION", async () => {
  /* The filtered list hides both writes from this token (permission-filter.test.ts); unfiltered, the call reaches the API gate. */
  const mcp = await startMcp({ permissions: ["khipu.read"], tools: unfilteredTools() });
  try {
    const s = await seeded(mcp);
    const r = await mcp.callTool("categorise_transaction", { transaction_id: s.tx, category_id: s.food });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /Not permitted/);
    assert.match(textOf(r), /khipu\.transactions\.write/);
    const rule = await mcp.callTool("create_rule", { pattern: "x", category_id: s.food });
    assert.equal(rule.isError, true);
    assert.match(textOf(rule), /khipu\.rules\.write/);
    assert.equal((await changes(mcp)).length, 0);
  } finally { await mcp.close(); }
});

test("CLEARING A CATEGORY IS A WRITE TOO, AND THE RESULT SAYS WHY THERE IS NONE, NEVER A NULL", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const s = await seeded(mcp);
    const set = { transaction_id: s.tx, category_id: s.food };
    await mcp.callTool("categorise_transaction", { ...set, confirm: written(await mcp.callTool("categorise_transaction", set)).confirmation });
    const clear = { transaction_id: s.tx, category_id: null };
    const p = written(await mcp.callTool("categorise_transaction", clear));
    assert.equal(p.result.category.status, "NONE");
    assert.equal(await categoryOf(mcp, s.tx), s.food, "the preview did not clear it");
    await mcp.callTool("categorise_transaction", { ...clear, confirm: p.confirmation });
    assert.equal(await categoryOf(mcp, s.tx), null);
  } finally { await mcp.close(); }
});

test("create_rule PREVIEWS HOW MUCH HISTORY IT WOULD RE-FILE, THEN CREATES ONE RULE ON CONFIRM", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const s = await seeded(mcp);
    const args = { pattern: "supermarkt", category_id: s.food };
    const p = await mcp.callTool("create_rule", args);
    assert.notEqual(p.isError, true, textOf(p));
    assert.equal(written(p).status, "PREVIEW");
    assert.equal(written(p).result.recategorised, 2);
    assert.match(textOf(p), /re-files 2/);
    assert.equal((await mcp.scope.store.rules.list()).length, 0);
    assert.equal(await categoryOf(mcp, s.sibling), null);
    assert.equal((await changes(mcp)).length, 0);

    const done = await mcp.callTool("create_rule", { ...args, confirm: written(p).confirmation });
    assert.notEqual(done.isError, true, textOf(done));
    assert.equal(written(done).status, "COMMITTED");
    assert.equal((await mcp.scope.store.rules.list()).length, 1);
    assert.equal(await categoryOf(mcp, s.sibling), s.food);
    const rows = (await changes(mcp)).filter((r) => r.operation === "createRule");
    assert.deepEqual([rows.length, rows[0].actorId], [1, mcp.tokenId]);

    await mcp.callTool("create_rule", { ...args, confirm: written(p).confirmation });
    assert.equal((await mcp.scope.store.rules.list()).length, 1, "re-confirming did not add a second rule");
  } finally { await mcp.close(); }
});
