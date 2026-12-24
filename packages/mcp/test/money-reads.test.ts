import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createCategory } from "@/lib/categories";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   THE EIGHT MONEY READ TOOLS (khipu-private#271) through the in-process MCP harness. Data is
   invented and written through the store; the harness validates every successful
   result against the tool's outputSchema and refuses holes. What is proved per tool:
   a KNOWN case and a WITHHELD case where the API has one, the cursor walk, filtered
   totals, and an isError result for bad input.
--------------------------------------------------------------------------- */

const NAMES = [
  "get_cashflow", "get_signals", "get_cash_position", "search_transactions",
  "list_accounts", "get_budgets", "list_goals", "list_subscriptions",
];

type Fig = { status: string; value?: unknown; reason?: string; provenance?: string };

async function account(mcp: McpHarness, name = "Everyday", currency = "EUR") {
  return mcp.scope.store.accounts.create({
    sourceKey: `manual-${randomUUID()}`, name, institution: null, kind: "checking", currency,
  });
}

test("EVERY MONEY TOOL IS LISTED WITH ALL FOUR ANNOTATIONS, AN OUTPUT SCHEMA AND A DESCRIPTION OF WHEN IT WITHHOLDS", async () => {
  const mcp = await startMcp();
  try {
    const { tools } = await mcp.client.listTools();
    for (const name of NAMES) {
      const t = tools.find((x) => x.name === name);
      assert.ok(t, `${name} is listed`);
      assert.deepEqual(t.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      assert.ok(t.outputSchema, `${name} has an outputSchema`);
      assert.match(t.description ?? "", /withheld|not recorded/i, `${name} says when it is withheld`);
    }
  } finally { await mcp.close(); }
});

/* -------------------------------- cashflow -------------------------------- */

async function seedMonth(mcp: McpHarness, withIncome: boolean) {
  const acct = await account(mcp);
  const food = await createCategory(mcp.scope, `Food ${randomUUID()}`, "variable");
  const row = await mcp.scope.store.transactions.create({
    accountId: acct.id, date: "2026-01-10", amount: -40, currency: "EUR", description: "SUPERMARKET", externalId: "m1",
  });
  await mcp.scope.store.transactions.reclassify(row.id, { categoryId: food.id, manualCategory: true });
  if (withIncome) {
    const pay = await createCategory(mcp.scope, `Pay ${randomUUID()}`, "income");
    const inc = await mcp.scope.store.transactions.create({
      accountId: acct.id, date: "2026-01-02", amount: 1000, currency: "EUR", description: "SALARY", externalId: "m2",
    });
    await mcp.scope.store.transactions.reclassify(inc.id, { categoryId: pay.id, manualCategory: true });
  }
}

test("A NAMED MONTH IS ONE API CALL; WITHOUT INCOME THE SAVINGS RATE IS WITHHELD WITH ITS REASON", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.read"] });
  try {
    await seedMonth(mcp, false);
    const r = await mcp.callTool("get_cashflow", { month: "2026-01" });
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { months: Array<{ id: string; savings_rate: Fig; spending: { total: Fig } }> };
    assert.equal(s.months.length, 1);
    assert.equal(s.months[0]!.id, "2026-01");
    assert.equal(s.months[0]!.savings_rate.status, "WITHHELD");
    assert.match(s.months[0]!.savings_rate.reason ?? "", /no income/);
    assert.deepEqual(s.months[0]!.spending.total.value, { amount: 40, currency: "EUR" });
    assert.match(textOf(r), /withheld/i);
    assert.deepEqual(mcp.requests, ["GET /api/token", "GET /api/cashflow-months/2026-01"]);
  } finally { await mcp.close(); }
});

test("WITH INCOME THE SAVINGS RATE IS KNOWN; THE RECENT MONTHS ARE READ NEWEST FIRST", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.read"] });
  try {
    await seedMonth(mcp, true);
    const r = await mcp.callTool("get_cashflow", { recent: 3 });
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { months: Array<{ id: string; savings_rate: Fig }> };
    assert.deepEqual(s.months.map((m) => m.id), ["2026-01"]);
    assert.equal(s.months[0]!.savings_rate.status, "KNOWN");
    assert.deepEqual(mcp.requests, ["GET /api/token", "GET /api/cashflow-months", "GET /api/cashflow-months/2026-01"]);
  } finally { await mcp.close(); }
});

test("A BAD MONTH, A MISSING MONTH AND BOTH ARGUMENTS ARE ERROR RESULTS", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.read"] });
  try {
    await seedMonth(mcp, false);
    for (const args of [{ month: "March" }, { month: "2025-12" }, { month: "2026-01", recent: 2 }]) {
      const r = await mcp.callTool("get_cashflow", args);
      assert.equal(r.isError, true, JSON.stringify(args));
    }
  } finally { await mcp.close(); }
});

/* ---------------------------- signals, cash position ---------------------- */

test("SIGNALS COME BACK WITH WHAT THEY REST ON, AND CASH POSITION WITH ITS RUNWAY WITHHELD AND WHY", async () => {
  const mcp = await startMcp({ permissions: ["khipu.read"] });
  try {
    const acct = await account(mcp);
    // A STATED rate of 0: an account with no rate entered claims no idle-cash yield.
    await mcp.scope.store.accounts.update(acct.id, { interestRate: 0 });
    await mcp.scope.store.balances.record({ accountId: acct.id, date: "2026-01-02", balance: 5000 });

    const sig = await mcp.callTool("get_signals");
    assert.notEqual(sig.isError, true, textOf(sig));
    const s = sig.structuredContent as { worth_money: Array<{ id: string; based_on: string[] }>; total_on_the_table: Fig };
    assert.ok(s.worth_money.length > 0 && s.worth_money.every((x) => x.based_on.length > 0));
    assert.equal(s.total_on_the_table.status, "KNOWN");

    const cash = await mcp.callTool("get_cash_position");
    assert.notEqual(cash.isError, true, textOf(cash));
    const c = cash.structuredContent as { runway: { months: Fig; liquid: Fig }; idle_cash: { total: Fig } };
    assert.equal(c.runway.months.status, "WITHHELD");
    assert.ok((c.runway.months.reason ?? "").length > 0);
    assert.match(textOf(cash), /withheld/i);
    assert.deepEqual(c.idle_cash.total.value, { amount: 5000, currency: "EUR" });
  } finally { await mcp.close(); }
});

test("SIGNALS NEED khipu.read: A NARROWER TOKEN IS AN ERROR RESULT NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.goals.read"], tools: unfilteredTools() });
  try {
    for (const tool of ["get_signals", "get_cash_position"]) {
      const r = await mcp.callTool(tool);
      assert.equal(r.isError, true);
      assert.match(textOf(r), /khipu\.read/);
    }
  } finally { await mcp.close(); }
});

/* ------------------------------ transactions ------------------------------ */

async function seedRows(mcp: McpHarness) {
  const acct = await account(mcp);
  const rent = await createCategory(mcp.scope, `Rent ${randomUUID()}`, "fixed");
  for (let i = 0; i < 23; i++) {
    await mcp.scope.store.transactions.create({
      accountId: acct.id, date: `2024-05-0${1 + (i % 3)}`, amount: -(i + 1), currency: "EUR",
      description: i === 4 ? "Needle cafe" : `Row ${i}`, externalId: `e-${i}`, categoryId: i % 2 ? rent.id : null,
    });
  }
  return { acct, rent };
}

type Page = { items: Array<{ id: number }>; next_cursor?: string; count: number; totals: Array<{ currency: string; amount: number }> };

test("THE CURSOR WALK RETURNS EVERY ROW ONCE AND EVERY PAGE CARRIES THE SET'S COUNT AND TOTALS", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.read"] });
  try {
    await seedRows(mcp);
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await mcp.callTool("search_transactions", { limit: 5, ...(cursor ? { cursor } : {}) });
      assert.notEqual(r.isError, true, textOf(r));
      const p = r.structuredContent as Page;
      seen.push(...p.items.map((i) => i.id));
      assert.equal(p.count, 23, "count is the whole set, not the page");
      assert.deepEqual(p.totals, [{ currency: "EUR", amount: -276 }], "totals are the whole set, not the page");
      cursor = p.next_cursor;
      assert.ok(++pages < 20);
    } while (cursor);
    assert.equal(pages, 5);
    assert.equal(seen.length, 23);
    assert.equal(new Set(seen).size, 23);
  } finally { await mcp.close(); }
});

test("FILTERS COMBINE AND THE TOTALS ARE OF THE FILTERED SET; A BAD CURSOR OR DATE IS AN ERROR RESULT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.transactions.read"] });
  try {
    const { acct, rent } = await seedRows(mcp);
    const r = await mcp.callTool("search_transactions", { account_id: acct.id, category_id: rent.id, limit: 2 });
    const p = r.structuredContent as Page;
    // odd i carry the category: amounts -2, -4, ..., -22 = -132, eleven rows
    assert.equal(p.count, 11);
    assert.deepEqual(p.totals, [{ currency: "EUR", amount: -132 }]);
    assert.equal(p.items.length, 2);
    assert.ok(p.next_cursor);

    const text = await mcp.callTool("search_transactions", { text: "needle" });
    const t = text.structuredContent as Page;
    assert.equal(t.count, 1);
    assert.deepEqual(t.totals, [{ currency: "EUR", amount: -5 }]);
    assert.equal(t.next_cursor, undefined);

    const none = await mcp.callTool("search_transactions", { text: "no such thing" });
    assert.deepEqual((none.structuredContent as Page).items, []);
    assert.equal((none.structuredContent as Page).count, 0);

    assert.equal((await mcp.callTool("search_transactions", { cursor: "not-a-cursor" })).isError, true);
    assert.equal((await mcp.callTool("search_transactions", { from: "yesterday" })).isError, true);
    assert.equal((await mcp.callTool("search_transactions", { bucket: "NOPE" })).isError, true);
  } finally { await mcp.close(); }
});

/* ----------------------------------- rest --------------------------------- */

test("ACCOUNTS: A BALANCE IS KNOWN WITH ITS PROVENANCE; NO BALANCE IS WITHHELD WITH A REASON", async () => {
  const mcp = await startMcp({ permissions: ["khipu.accounts.read"] });
  try {
    const known = await account(mcp, "Everyday");
    await mcp.scope.store.balances.record({ accountId: known.id, date: "2026-01-02", balance: 1234.5 });
    await account(mcp, "Empty");
    const r = await mcp.callTool("list_accounts");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { items: Array<{ name: string; balance: Fig; base_balance: Fig }> };
    const by = Object.fromEntries(s.items.map((a) => [a.name, a]));
    assert.deepEqual(by.Everyday!.balance, { status: "KNOWN", value: { amount: 1234.5, currency: "EUR" }, provenance: "REPORTED" });
    assert.equal(by.Empty!.balance.status, "WITHHELD");
    assert.ok((by.Empty!.balance.reason ?? "").length > 0);
    assert.equal(by.Empty!.base_balance.status, "WITHHELD");
    assert.match(textOf(r), /2 account/);
  } finally { await mcp.close(); }
});

test("BUDGETS: WITH NO INCOME THE PLAN IS WITHHELD, NOT NEGATIVE", async () => {
  /* transactions.read too: the observed income and spend are derived from them (F-fda9143376). */
  const mcp = await startMcp({ permissions: ["khipu.budgets.read", "khipu.transactions.read"] });
  try {
    const food = await createCategory(mcp.scope, `Food ${randomUUID()}`, "variable");
    await mcp.scope.store.budgets.set(food.id, 400);
    const r = await mcp.callTool("get_budgets");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { items: Array<{ monthly: { amount: number } }>; unallocated: Fig; total_budgeted: Fig };
    assert.equal(s.items[0]!.monthly.amount, 400);
    assert.equal(s.total_budgeted.status, "KNOWN");
    assert.equal(s.unallocated.status, "WITHHELD");
    assert.match(s.unallocated.reason ?? "", /income/);
  } finally { await mcp.close(); }
});

test("GOALS: PROGRESS IS KNOWN WITH A FUNDING ACCOUNT AND WITHHELD WITHOUT ONE", async () => {
  const mcp = await startMcp({ permissions: ["khipu.goals.read"], tools: unfilteredTools() });
  try {
    const acct = await account(mcp, "Savings");
    await mcp.scope.store.balances.record({ accountId: acct.id, date: "2026-01-02", balance: 1000 });
    const funded = await mcp.scope.store.goals.create({ name: "Car", target: 5000, targetDate: "2099-01-01" });
    await mcp.scope.store.goals.setFunding(funded.id, [acct.id]);
    await mcp.scope.store.goals.create({ name: "Boat", target: 100 });
    const r = await mcp.callTool("list_goals");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { items: Array<{ name: string; progress: Fig; months_to_target?: number }> };
    const by = Object.fromEntries(s.items.map((g) => [g.name, g]));
    assert.equal(by.Car!.progress.status, "KNOWN");
    assert.equal(by.Boat!.progress.status, "WITHHELD");
    assert.match(by.Boat!.progress.reason ?? "", /funding source/);
    assert.equal(by.Boat!.months_to_target, undefined);
  } finally { await mcp.close(); }
});

test("SUBSCRIPTIONS: A PRICED ONE IS KNOWN, AN UNPRICED ONE WITHHOLDS ITS COST WITH A REASON", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"] });
  try {
    await mcp.scope.store.subscriptions.create({ name: "Gym", amount: 30, cycle: "half-yearly", kind: "membership" });
    await mcp.scope.store.subscriptions.create({ name: "Mystery" });
    const r = await mcp.callTool("list_subscriptions");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { items: Array<{ name: string; per_year: Fig }> };
    const by = Object.fromEntries(s.items.map((x) => [x.name, x]));
    assert.deepEqual(by.Gym!.per_year.value, { amount: 60, currency: "EUR" });
    assert.equal(by.Mystery!.per_year.status, "WITHHELD");
    assert.ok((by.Mystery!.per_year.reason ?? "").length > 0);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE RESOURCE'S PERMISSION IS AN ERROR RESULT NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.categories.read"], tools: unfilteredTools() });
  try {
    const want: Record<string, string> = {
      get_cashflow: "transactions", search_transactions: "transactions", list_accounts: "accounts",
      get_budgets: "budgets", list_goals: "goals", list_subscriptions: "subscriptions",
    };
    for (const [tool, resource] of Object.entries(want)) {
      const r = await mcp.callTool(tool, tool === "get_cashflow" ? { recent: 1 } : {});
      assert.equal(r.isError, true, tool);
      assert.match(textOf(r), new RegExp(`khipu\\.${resource}\\.read`), tool);
    }
  } finally { await mcp.close(); }
});
