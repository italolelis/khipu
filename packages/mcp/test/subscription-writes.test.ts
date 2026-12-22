import assert from "node:assert/strict";
import { test } from "node:test";
import { createCategory } from "@/lib/categories";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   THE SUBSCRIPTION WRITE TOOLS (#145): create, update and end a tracked subscription
   through MCP. They change Khipu's own records and nothing else: no payment method,
   no provider, no external cancellation. Every value is invented.

   The life of one subscription is the spine: an ANNUAL one in a currency that is not
   the base, created, edited, ended, and read back through `list_subscriptions` after
   each step, because the read is what an agent trusts afterwards.
--------------------------------------------------------------------------- */

const WRITE = { permissions: ["khipu.subscriptions.write", "khipu.subscriptions.read"] as const };

type Written = { status: string; confirmation?: string; result: { subscription: Record<string, unknown> } };
const written = (r: Awaited<ReturnType<McpHarness["callTool"]>>) => r.structuredContent as Written;

/** Preview, then confirm with the handle: the two calls an agent makes for every write. */
async function commit(mcp: McpHarness, tool: string, args: Record<string, unknown>) {
  const preview = await mcp.callTool(tool, args);
  assert.notEqual(preview.isError, true, textOf(preview));
  assert.equal(written(preview).status, "PREVIEW");
  const done = await mcp.callTool(tool, { ...args, confirm: written(preview).confirmation });
  assert.notEqual(done.isError, true, textOf(done));
  assert.equal(written(done).status, "COMMITTED");
  return written(done).result.subscription;
}

type Listed = { id: number; name: string; status: string; currency: string; cycle: string;
  amount: { status: string; value?: { amount: number; currency: string }; provenance?: string };
  anchor_on?: string; ended_on?: string; category_id?: string; note?: string;
  observed?: { charges: number } };

async function listed(mcp: McpHarness, id: number): Promise<Listed | undefined> {
  const r = await mcp.callTool("list_subscriptions");
  assert.notEqual(r.isError, true, textOf(r));
  return (r.structuredContent as { items: Listed[] }).items.find((s) => s.id === id);
}

test("create_subscription: AN ANNUAL ONE IN A NON-BASE CURRENCY IS PREVIEWED, THEN STORED WITH A STABLE ID THE LIST READS BACK", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const args = { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14", note: "team plan" };

    const preview = await mcp.callTool("create_subscription", args);
    assert.notEqual(preview.isError, true, textOf(preview));
    assert.equal(written(preview).status, "PREVIEW");
    assert.equal((await mcp.scope.store.subscriptions.list()).length, 0, "a preview stores nothing");

    const done = await mcp.callTool("create_subscription", { ...args, confirm: written(preview).confirmation });
    assert.notEqual(done.isError, true, textOf(done));
    assert.equal(written(done).status, "COMMITTED");
    const id = written(done).result.subscription.id;
    assert.equal(typeof id, "number");

    const row = await listed(mcp, id as number);
    assert.ok(row, "the new subscription is listed");
    assert.equal(row.name, "Code host");
    assert.equal(row.currency, "USD");
    assert.equal(row.cycle, "YEARLY");
    assert.equal(row.anchor_on, "2026-03-14");
    assert.equal(row.note, "team plan");
    assert.deepEqual(row.amount, { status: "KNOWN", value: { amount: 120, currency: "USD" }, provenance: "REPORTED" });
  } finally { await mcp.close(); }
});

test("update_subscription: ONLY THE FIELDS SENT CHANGE; THE REST STAY AS STORED", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const software = (await createCategory(mcp.scope, `Software ${mcp.scope.userId}`, "fixed")).id;
    const created = await commit(mcp, "create_subscription",
      { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14", note: "team plan" });
    const id = created.id as number;

    const after = await commit(mcp, "update_subscription", { subscription_id: id, amount: 144, category_id: software });
    assert.equal(after.id, id, "the same subscription, by its stable id");

    const row = await listed(mcp, id);
    assert.ok(row);
    assert.deepEqual(row.amount, { status: "KNOWN", value: { amount: 144, currency: "USD" }, provenance: "REPORTED" });
    assert.equal(row.category_id, software);
    assert.equal(row.name, "Code host");
    assert.equal(row.cycle, "YEARLY");
    assert.equal(row.anchor_on, "2026-03-14");
    assert.equal(row.note, "team plan");
    assert.equal(row.status, "ACTIVE");
  } finally { await mcp.close(); }
});

test("end_subscription: ENDED ON THE DATE GIVEN, WITH ITS ATTACHED CHARGES AND TERMS KEPT", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const { scope } = mcp;
    const created = await commit(mcp, "create_subscription",
      { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2025-03-14" });
    const id = created.id as number;
    const account = (await scope.store.accounts.create({
      sourceKey: `manual-usd-${scope.userId}`, name: "Dollar card", institution: null, kind: "checking", currency: "USD",
    })).id;
    const charge = (await scope.store.transactions.create({
      accountId: account, date: "2025-03-14", amount: -120, currency: "USD",
      description: "CODE HOST ANNUAL", counterparty: "Code host", externalId: "sub-1",
    })).id;
    await scope.store.transactions.attachToSubscription(id, [charge]);

    const ended = await commit(mcp, "end_subscription", { subscription_id: id, ended_on: "2026-03-13" });
    assert.equal(ended.status, "ENDED");

    const row = await listed(mcp, id);
    assert.ok(row, "an ended subscription is still listed: its history is kept");
    assert.equal(row.status, "ENDED");
    assert.equal(row.ended_on, "2026-03-13");
    assert.equal(row.cycle, "YEARLY");
    assert.equal(row.observed?.charges, 1, "the attached charge is still counted");
    assert.equal((await scope.store.transactions.find(charge))?.subscriptionId, id, "the charge still points at it");
  } finally { await mcp.close(); }
});

test("update_subscription: null CLEARS THE CATEGORY OR THE NOTE; A FREE ONE (amount 0) IS ACCEPTED, AS IN THE APP", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const software = (await createCategory(mcp.scope, `Software ${mcp.scope.userId}`, "fixed")).id;
    const id = (await commit(mcp, "create_subscription", {
      name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14", category_id: software, note: "team plan",
    })).id as number;

    await commit(mcp, "update_subscription", { subscription_id: id, category_id: null, note: null, amount: 0 });

    const row = await listed(mcp, id);
    assert.ok(row);
    assert.equal(row.category_id, undefined, "the Category is cleared");
    assert.equal(row.note, undefined, "the note is cleared");
    assert.equal(row.anchor_on, "2026-03-14", "what was not sent stays");
    assert.equal(row.amount.status, "KNOWN");
    assert.equal(row.amount.value?.amount, 0);
  } finally { await mcp.close(); }
});

const WRITES = ["create_subscription", "update_subscription", "end_subscription"];

test("A READ-ONLY TOKEN IS SHOWN list_subscriptions AND NONE OF THE WRITES; A WRITER SEES ALL FOUR", async () => {
  const reader = await startMcp({ permissions: ["khipu.subscriptions.read"] });
  try {
    const names = (await reader.client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("list_subscriptions"));
    for (const w of WRITES) assert.ok(!names.includes(w), `${w} is hidden from a read-only token`);
  } finally { await reader.close(); }

  const writer = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const names = (await writer.client.listTools()).tools.map((t) => t.name);
    for (const w of ["list_subscriptions", ...WRITES]) assert.ok(names.includes(w), `${w} is listed to a writer`);
  } finally { await writer.close(); }
});

test("A TOKEN WITHOUT khipu.subscriptions.write IS REFUSED BY THE API, NAMING IT, AND NOTHING IS WRITTEN", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const stored = await mcp.scope.store.subscriptions.create({ name: "Gym", amount: 30, cycle: "monthly" });
    const calls: [string, Record<string, unknown>][] = [
      ["create_subscription", { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14" }],
      ["update_subscription", { subscription_id: stored.id, amount: 40 }],
      ["end_subscription", { subscription_id: stored.id, ended_on: "2026-03-13" }],
    ];
    const before = JSON.stringify(await mcp.scope.store.subscriptions.list());
    for (const [tool, args] of calls) {
      const r = await mcp.callTool(tool, args);
      assert.equal(r.isError, true, tool);
      assert.match(textOf(r), /Not permitted/);
      assert.ok(textOf(r).includes("khipu.subscriptions.write"), `${tool} names the Permission: ${textOf(r)}`);
    }
    assert.equal(JSON.stringify(await mcp.scope.store.subscriptions.list()), before, "nothing changed");
    assert.equal((await mcp.scope.store.audit.list(100)).filter((r) => r.actor === "PAT").length, 0, "nothing audited");
  } finally { await mcp.close(); }
});

test("ANOTHER OWNER'S SUBSCRIPTION CANNOT BE CHANGED OR ENDED: REFUSED AT THE PREVIEW, THEIR ROW UNTOUCHED", async () => {
  const owner = await startMcp({ permissions: [...WRITE.permissions] });
  const other = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const theirs = (await commit(owner, "create_subscription",
      { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14" })).id as number;
    const before = await listed(owner, theirs);

    for (const [tool, args] of [
      ["update_subscription", { subscription_id: theirs, amount: 1 }],
      ["end_subscription", { subscription_id: theirs, ended_on: "2026-03-13" }],
    ] as const) {
      const r = await other.callTool(tool, args);
      assert.equal(r.isError, true, `${tool} on another owner's id is refused`);
      assert.equal((r.structuredContent as { status?: string } | undefined)?.status, undefined, "no preview, so no confirmation to use");
    }
    assert.deepEqual(await listed(owner, theirs), before, "the owner's row is exactly as it was");
    assert.equal(await listed(other, theirs), undefined, "and it is not in the other owner's list");
  } finally { await owner.close(); await other.close(); }
});

test("INVALID INPUT IS REFUSED WITH THE FIELD NAMED AND WHAT IS WRONG, AND NOTHING IS WRITTEN, NOT EVEN THE VALID PART", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const id = (await commit(mcp, "create_subscription",
      { name: "Code host", amount: 120, currency: "USD", cycle: "YEARLY", anchor_on: "2026-03-14" })).id as number;
    const before = await listed(mcp, id);
    const refusals: [string, Record<string, unknown>, RegExp][] = [
      ["create_subscription", { name: "Gym", amount: 30, currency: "usd", cycle: "MONTHLY", anchor_on: "2026-01-05" }, /currency/],
      ["create_subscription", { name: "Gym", amount: 30, currency: "EUR", cycle: "MONTHLY", anchor_on: "05/01/2026" }, /anchor_on/],
      ["create_subscription", { name: "Gym", amount: 30, currency: "EUR", cycle: "DAILY", anchor_on: "2026-01-05" }, /billing cycle/],
      ["update_subscription", { subscription_id: id, amount: 144, cycle: "DAILY" }, /billing cycle/],
      ["end_subscription", { subscription_id: id, ended_on: "2026-02-30" }, /ended_on/],
    ];
    for (const [tool, args, names] of refusals) {
      const r = await mcp.callTool(tool, args);
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(args)} is refused`);
      assert.match(textOf(r), names, `${tool} says what to fix: ${textOf(r)}`);
    }
    assert.deepEqual(await listed(mcp, id), before, "the subscription kept its price, cycle and status");
    assert.equal((await mcp.scope.store.subscriptions.list()).length, 1, "no second subscription was created");
  } finally { await mcp.close(); }
});

test("ANNOTATIONS ARE DECIDED PER TOOL, ALL FOUR SET, AND EACH DESCRIPTION SAYS IT CHANGES ONLY KHIPU'S RECORD", async () => {
  const mcp = await startMcp({ permissions: [...WRITE.permissions] });
  try {
    const { tools } = await mcp.client.listTools();
    const expected: Record<string, [destructive: boolean, idempotent: boolean]> = {
      create_subscription: [false, false], update_subscription: [false, true], end_subscription: [false, true],
    };
    for (const [name, [destructiveHint, idempotentHint]] of Object.entries(expected)) {
      const t = tools.find((x) => x.name === name);
      assert.ok(t, `${name} is listed`);
      assert.deepEqual(t.annotations, { readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: false }, name);
      assert.match(t.description ?? "", /preview/);
      assert.match(t.description ?? "", /Khipu's record only/, `${name} says what it does not do`);
    }
  } finally { await mcp.close(); }
});
