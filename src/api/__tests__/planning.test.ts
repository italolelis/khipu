import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   CASHFLOW AND BUDGETS OVER HTTP (khipu-private#252), through `callApi` so every
   response is also checked against the spec. What is pinned: the writes and
   their dry runs, a figure that is withheld rather than zero, 404 for someone
   else's id, and a Permission that is the resource's and not a neighbour's.
--------------------------------------------------------------------------- */

async function owner(permissions: Permission[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `p-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const ALL: Permission[] = [
  "khipu.budgets.write", "khipu.budgets.read",
  "khipu.transactions.read", "khipu.categories.read",
];

async function category(scope: ReturnType<typeof scopeFor>, name: string, bucket = "variable") {
  return (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket })).id;
}

/* -------------------------------- budgets -------------------------------- */

test("A BUDGET IS SET, READ BACK WITH ITS CURRENCY, AND REMOVED; A DRY RUN STORES NOTHING", async () => {
  const { scope, headers } = await owner(ALL);
  const id = await category(scope, "Food");

  const dry = await callApi("PUT", `/api/budgets/${id}?dry_run=true`, { headers, json: { monthly: 400 } });
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.deepEqual(((await callApi("GET", "/api/budgets", { headers })).body as { items: unknown[] }).items, []);

  const set = await callApi("PUT", `/api/budgets/${id}`, { headers, json: { monthly: 400 } });
  assert.deepEqual((set.body as { monthly: unknown }).monthly, { amount: 400, currency: "EUR" });
  const read = (await callApi("GET", "/api/budgets", { headers })).body as {
    items: Array<{ category_id: string; monthly: { amount: number } }>; unallocated: { status: string; reason?: string };
  };
  assert.deepEqual(read.items.map((i) => [i.category_id, i.monthly.amount]), [[id, 400]]);
  /* No income stated or observed: a plan cannot be measured, and the figure says why rather than printing -400. */
  assert.equal(read.unallocated.status, "WITHHELD");
  assert.match(read.unallocated.reason ?? "", /income/);

  assert.equal((await callApi("DELETE", `/api/budgets/${id}`, { headers })).status, 200);
  assert.deepEqual(((await callApi("GET", "/api/budgets", { headers })).body as { items: unknown[] }).items, []);
  const audit = (await scope.store.audit.list(10)).filter((r) => r.actor === "PAT").map((r) => r.operation);
  assert.deepEqual(audit.sort(), ["clearBudget", "setBudget"]);
});

test("A ZERO BUDGET IS REFUSED, A STRANGER'S CATEGORY IS 404, AND CLEARING NOTHING IS STILL 200", async () => {
  const { scope, headers } = await owner(ALL);
  const mine = await category(scope, "Food");
  assert.equal((await callApi("PUT", `/api/budgets/${mine}`, { headers, json: { monthly: 0 } })).status, 400);

  const other = await owner(ALL);
  const theirs = await category(other.scope, "Fuel");
  assert.equal((await callApi("PUT", `/api/budgets/${theirs}`, { headers, json: { monthly: 50 } })).status, 404);
  assert.equal((await callApi("DELETE", `/api/budgets/${theirs}`, { headers })).status, 404);
  assert.equal((await callApi("DELETE", `/api/budgets/${mine}`, { headers })).status, 200);
});

test("ACCEPTING BUDGETS IS ALL OR NONE: ONE FOREIGN ID SAVES NOTHING, AND 0 TAKES ONE OFF", async () => {
  const { scope, headers } = await owner(ALL);
  const a = await category(scope, "Food"); const b = await category(scope, "Fuel");
  const stranger = await category((await owner(ALL)).scope, "Gym");

  const bad = await callApi("POST", "/api/budget-suggestion-acceptances", {
    headers, json: { picks: [{ category_id: a, monthly: 100 }, { category_id: stranger, monthly: 10 }] },
  });
  assert.equal(bad.status, 404);
  assert.deepEqual((await scope.store.reports.budgetLines()), []);

  const ok = await callApi("POST", "/api/budget-suggestion-acceptances", {
    headers, json: { picks: [{ category_id: a, monthly: 100 }, { category_id: b, monthly: 0 }] },
  });
  assert.deepEqual([(ok.body as { saved: number }).saved, (ok.body as { removed: number }).removed], [1, 1]);
  assert.deepEqual((await scope.store.reports.budgetLines()).map((x) => x.categoryId), [a]);
});

test("A TOKEN WITH ONLY budgets.read CANNOT WRITE, AND ONE WITH ONLY ai.write CANNOT SAVE A PLAN", async () => {
  const read = await owner(["khipu.budgets.read"]);
  const id = await category(read.scope, "Food");
  assert.equal((await callApi("PUT", `/api/budgets/${id}`, { headers: read.headers, json: { monthly: 5 } })).status, 403);

  const ai = await owner(["khipu.ai.write"]);
  const c = await category(ai.scope, "Food");
  assert.equal((await callApi("POST", "/api/budget-suggestion-acceptances", {
    headers: ai.headers, json: { picks: [{ category_id: c, monthly: 5 }] },
  })).status, 403, "the AI Permission is not a back door to budgets");
  /* ai.write alone also cannot START a plan: the result carries what was spent. */
  assert.equal((await callApi("POST", "/api/budget-plan-suggestions", { headers: ai.headers })).status, 403);
});

test("A PLAN WITH NO MODEL KEY IS REFUSED BEFORE A JOB IS CLAIMED", async () => {
  const { scope, headers } = await owner([...ALL, "khipu.ai.write"]);
  const r = await callApi("POST", "/api/budget-plan-suggestions", { headers });
  assert.equal(r.status, 422);
  assert.equal((await scope.store.reports.budgetLines()).length, 0);
});

async function savings(scope: ReturnType<typeof scopeFor>, name = "Rainy day") {
  return (await scope.store.accounts.create({
    name, sourceKey: `manual-${randomUUID()}`, institution: null, kind: "savings", currency: "EUR",
  })).id;
}

/* -------------------------------- cashflow -------------------------------- */

test("A MONTH THAT DOES NOT EXIST IS 404, AND A MONTH WITH NO INCOME WITHHOLDS ITS SAVINGS RATE", async () => {
  const { scope, headers } = await owner(["khipu.transactions.read"]);
  const acct = await savings(scope, "Main");
  const food = await category(scope, "Food");
  await scope.store.transactions.create({
    accountId: acct, date: "2026-01-10", amount: -40, description: "SUPERMARKET", externalId: "t1",
  });
  await scope.store.transactions.reclassify(
    (await scope.store.reports.uncategorisedTransactions())[0]!.id, { categoryId: food, manualCategory: true },
  );

  const months = (await callApi("GET", "/api/cashflow-months", { headers })).body as { items: Array<{ id: string }> };
  assert.deepEqual(months.items.map((m) => m.id), ["2026-01"]);

  const m = (await callApi("GET", "/api/cashflow-months/2026-01", { headers })).body as {
    savings_rate: { status: string; reason?: string };
    spending: { total: { status: string; value: { amount: number; currency: string } } };
    lines: Array<{ category: string; amount: { amount: number } }>;
  };
  assert.equal(m.savings_rate.status, "WITHHELD");
  assert.match(m.savings_rate.reason ?? "", /no income/);
  assert.equal(m.spending.total.value.amount, 40);
  assert.deepEqual(m.lines.map((l) => [l.category, l.amount.amount]), [["Food", 40]]);

  assert.equal((await callApi("GET", "/api/cashflow-months/2025-12", { headers })).status, 404);
  assert.equal((await callApi("GET", "/api/cashflow-months/March", { headers })).status, 400);
});

test("CASHFLOW NEEDS transactions.read, NOT A NEIGHBOUR'S PERMISSION", async () => {
  const { headers } = await owner(["khipu.budgets.read", "khipu.subscriptions.read"]);
  assert.equal((await callApi("GET", "/api/cashflow-months", { headers })).status, 403);
});
