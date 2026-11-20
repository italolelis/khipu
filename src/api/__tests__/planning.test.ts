import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   CASHFLOW, BUDGETS AND GOALS OVER HTTP (khipu-private#252), through `callApi` so every
   response is also checked against the spec. What is pinned: the writes and
   their dry runs, the merge patch that must not clear a Goal's Funding source,
   a figure that is withheld rather than zero, 404 for someone else's id, and a
   Permission that is the resource's and not a neighbour's.
--------------------------------------------------------------------------- */

const MERGE = "application/merge-patch+json";

async function owner(permissions: Permission[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `p-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const ALL: Permission[] = [
  "khipu.budgets.write", "khipu.budgets.read", "khipu.goals.write", "khipu.goals.read",
  "khipu.transactions.read", "khipu.categories.read",
];

async function category(scope: ReturnType<typeof scopeFor>, name: string, bucket = "variable") {
  return (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket })).id;
}

const patch = (h: Record<string, string>, path: string, body: unknown) =>
  callApi("PATCH", path, { headers: h, raw: { body: JSON.stringify(body), contentType: MERGE } });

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

/* ---------------------------------- goals -------------------------------- */

async function savings(scope: ReturnType<typeof scopeFor>, name = "Rainy day") {
  return (await scope.store.accounts.create({
    name, sourceKey: `manual-${randomUUID()}`, institution: null, kind: "savings", currency: "EUR",
  })).id;
}

test("A GOAL WITH NO FUNDING SOURCE WITHHOLDS PROGRESS RATHER THAN READING ZERO", async () => {
  const { headers } = await owner(ALL);
  const made = await callApi("POST", "/api/goals", { headers, json: { name: "Car", target: 5000 } });
  assert.equal(made.status, 201);
  const id = (made.body as { id: string }).id;
  assert.equal(made.headers.get("location"), `/api/goals/${id}`);

  const goals = (await callApi("GET", "/api/goals", { headers })).body as {
    items: Array<{ id: string; progress: { status: string; reason?: string }; remaining: { status: string };
      required_per_month: { status: string }; months_to_target: number | null }>;
    total_progress: { status: string };
  };
  const g = goals.items.find((x) => x.id === id)!;
  assert.equal(g.progress.status, "WITHHELD");
  assert.match(g.progress.reason ?? "", /funding source/);
  assert.equal(g.remaining.status, "WITHHELD");
  assert.equal(g.required_per_month.status, "WITHHELD");
  assert.equal(g.months_to_target, null);
  assert.equal(goals.total_progress.status, "WITHHELD", "a sum of nothing is not zero saved");
});

test("A MERGE PATCH THAT NAMES ONLY THE TARGET KEEPS THE FUNDING; null CLEARS THE DATE", async () => {
  const { scope, headers } = await owner(ALL);
  const acct = await savings(scope);
  const made = await callApi("POST", "/api/goals", {
    headers, json: { name: "Car", target: 5000, target_date: "2030-01-01", funded_by: [acct] },
  });
  const id = (made.body as { id: string }).id;

  const dry = await patch(headers, `/api/goals/${id}?dry_run=true`, { target: 9000 });
  assert.equal(dry.status, 200);
  assert.equal((await scope.store.goals.find(id))!.target, 5000);

  assert.equal((await patch(headers, `/api/goals/${id}`, { target: 9000 })).status, 200);
  const stored = await scope.store.goals.find(id);
  assert.equal(stored!.target, 9000);
  assert.equal(stored!.targetDate, "2030-01-01");
  assert.deepEqual((await scope.store.goals.funding()).map((l) => l.accountId), [acct], "the funding source survived");

  await patch(headers, `/api/goals/${id}`, { target_date: null });
  assert.equal((await scope.store.goals.find(id))!.targetDate ?? null, null);
  assert.equal((await patch(headers, `/api/goals/${id}`, { name: null })).status, 400);
});

test("AN ACCOUNT FUNDS ONE GOAL: THE SECOND LINK IS 422 AND LEAVES THE FIRST GOAL ALONE", async () => {
  const { scope, headers } = await owner(ALL);
  const acct = await savings(scope);
  await callApi("POST", "/api/goals", { headers, json: { name: "A", target: 100, funded_by: [acct] } });
  const second = await callApi("POST", "/api/goals", { headers, json: { name: "B", target: 100, funded_by: [acct] } });
  assert.equal(second.status, 422);
  assert.equal((await scope.store.goals.funding()).length, 1);
});

test("DELETING A GOAL IS 200, A STRANGER'S GOAL IS 404 AND IS NOT TOUCHED", async () => {
  const { scope, headers } = await owner(ALL);
  const theirs = await owner(ALL);
  const t = await callApi("POST", "/api/goals", { headers: theirs.headers, json: { name: "Theirs", target: 10 } });
  const tid = (t.body as { id: string }).id;
  assert.equal((await callApi("DELETE", `/api/goals/${tid}`, { headers })).status, 404);
  assert.equal((await patch(headers, `/api/goals/${tid}`, { target: 1 })).status, 404);
  assert.ok(await theirs.scope.store.goals.find(tid));

  const mine = (await callApi("POST", "/api/goals", { headers, json: { name: "Mine", target: 10 } })).body as { id: string };
  assert.equal((await callApi("DELETE", `/api/goals/${mine.id}?dry_run=true`, { headers })).status, 200);
  assert.ok(await scope.store.goals.find(mine.id), "a dry run deleted nothing");
  assert.equal((await callApi("DELETE", `/api/goals/${mine.id}`, { headers })).status, 200);
});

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
  const { headers } = await owner(["khipu.budgets.read", "khipu.goals.read"]);
  assert.equal((await callApi("GET", "/api/cashflow-months", { headers })).status, 403);
});
