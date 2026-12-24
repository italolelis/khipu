import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   RULES OVER HTTP (khipu-private#246), through `callApi`, so every response is also checked
   against the spec. Copies the conventions of account-writes.test.ts.
--------------------------------------------------------------------------- */

const MERGE = "application/merge-patch+json";

async function owner(permissions: Permission[] = ["khipu.rules.write", "khipu.rules.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `r-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  const cat = await scope.store.categories.create({ name: "Coffee", slug: "coffee", bucket: "variable" });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, cat, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

type Wire = { id: number; pattern: string; match_field: string; priority: number; recategorised: number; dry_run?: boolean };

test("CREATE ANSWERS 201 WITH LOCATION, SAYS WHAT MOVED, AND AUDITS THE TOKEN", async () => {
  const { scope, cat, tokenId, headers } = await owner();
  const r = await callApi("POST", "/api/rules", { headers, json: { pattern: "coffee", category_id: cat.id } });
  assert.equal(r.status, 201);
  const body = r.body as Wire;
  assert.equal(r.headers.get("location"), `/api/rules/${body.id}`);
  assert.equal(body.recategorised, 1);
  assert.equal(body.match_field, "DESCRIPTION");
  const rows = await changes(scope);
  assert.deepEqual([rows[0].actorId, rows[0].operation, rows[0].target], [tokenId, "createRule", `rule:${body.id}`]);

  const list = await callApi("GET", "/api/rules", { headers });
  assert.equal((list.body as { items: Wire[] }).items.length, 1);
});

test("DRY RUN: SAME COUNTS, NOTHING STORED OR LOGGED", async () => {
  const { scope, cat, headers } = await owner();
  const r = await callApi("POST", "/api/rules?dry_run=true", { headers, json: { pattern: "coffee", category_id: cat.id } });
  assert.equal(r.status, 201);
  assert.equal((r.body as Wire).dry_run, true);
  assert.equal((r.body as Wire).recategorised, 1);
  assert.equal((await scope.store.rules.list()).length, 0);
  assert.equal((await scope.store.transactions.list())[0].categoryId, null);
  assert.equal((await changes(scope)).length, 0);
});

test("PATCH IS A MERGE PATCH; DELETE IS 200 AND ITS DRY RUN KEEPS THE RULE", async () => {
  const { scope, cat, headers } = await owner();
  const made = (await callApi("POST", "/api/rules", { headers, json: { pattern: "coffee", category_id: cat.id } })).body as Wire;
  const patched = await callApi("PATCH", `/api/rules/${made.id}`, {
    headers, raw: { body: JSON.stringify({ priority: 3, match_field: "COUNTERPARTY_ONLY" }), contentType: MERGE },
  });
  assert.equal(patched.status, 200);
  assert.deepEqual([(patched.body as Wire).priority, (patched.body as Wire).pattern, (patched.body as Wire).match_field],
    [3, "coffee", "COUNTERPARTY_ONLY"]);

  const dry = await callApi("DELETE", `/api/rules/${made.id}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.body, { deleted: { id: String(made.id), effects: { transactions_refiled: 0 } }, dry_run: true });
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.equal((await scope.store.rules.list()).length, 1);

  assert.equal((await callApi("DELETE", `/api/rules/${made.id}`, { headers })).status, 200);
  assert.equal((await scope.store.rules.list()).length, 0);
});

test("PATTERN VALIDATION, DRIFT AND RE-APPLICATION", async () => {
  const { scope, cat, headers } = await owner();
  const bad = await callApi("POST", "/api/rule-pattern-validations", { headers, json: { pattern: "/(/" } });
  assert.equal(bad.status, 200);
  assert.equal((bad.body as { valid: boolean }).valid, false);
  assert.equal(((await callApi("POST", "/api/rule-pattern-validations", { headers, json: { pattern: "ok" } })).body as { valid: boolean }).valid, true);

  await scope.store.rules.create({ pattern: "coffee", categoryId: cat.id, priority: 10 });
  assert.equal(((await callApi("GET", "/api/rule-drift", { headers })).body as { drift: number }).drift, 1);

  const dry = await callApi("POST", "/api/rule-applications?dry_run=true", { headers });
  assert.deepEqual(dry.body, { recategorised: 1, dry_run: true });
  assert.equal((await scope.store.transactions.list())[0].categoryId, null);

  const real = await callApi("POST", "/api/rule-applications", { headers });
  assert.deepEqual(real.body, { recategorised: 1 });
  assert.equal((await scope.store.transactions.list())[0].categoryId, cat.id);
});

test("A SETTLED TRANSFER ROW SURVIVES POST /rule-applications", async () => {
  const { scope, cat, headers } = await owner();
  const [account] = await scope.store.accounts.list();
  const peer = await scope.store.accounts.create({
    name: "Broker cash", sourceKey: `manual-peer-${scope.userId}`, institution: "traderepublic", kind: "brokerage", currency: "EUR",
  });
  // The pair is real: netting runs before the sweep and drops a peer with no partner row behind it.
  await scope.store.transactions.create({
    accountId: peer.id, date: "2026-01-03", amount: 1500, description: "Deposit", externalId: "settled-in",
  });
  await scope.store.rules.create({ pattern: "/^trade\\b/i", matchField: "description", marksInternal: true, priority: 1 });
  await scope.store.rules.create({ pattern: "trade republic", categoryId: cat.id, priority: 10 });
  const row = await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-03", amount: -1500, description: "Trade Republic a67c",
    externalId: "settled", isInternal: false, categoryId: cat.id, transferPeerAccountId: peer.id,
  });
  const r = await callApi("POST", "/api/rule-applications", { headers });
  assert.equal(r.status, 200);
  const after = (await scope.store.transactions.find(row.id))!;
  assert.deepEqual([after.isInternal, after.categoryId], [false, cat.id]);
});

test("PERMISSIONS: A READ TOKEN CANNOT WRITE OR RE-APPLY", async () => {
  const { headers } = await owner(["khipu.rules.read"]);
  assert.equal((await callApi("POST", "/api/rules", { headers, json: { pattern: "x", marks_internal: true } })).status, 403);
  assert.equal((await callApi("POST", "/api/rule-applications", { headers })).status, 403);
  assert.equal((await callApi("GET", "/api/rules", { headers })).status, 200);
});

test("TWO USERS: THE OTHER'S RULES, CATEGORIES AND DRIFT ARE INVISIBLE", async () => {
  const a = await owner();
  const b = await owner();
  const theirs = await b.scope.store.rules.create({ pattern: "coffee", categoryId: b.cat.id, priority: 1 });

  assert.deepEqual((await callApi("GET", "/api/rules", { headers: a.headers })).body, { items: [] });
  assert.equal(((await callApi("GET", "/api/rule-drift", { headers: a.headers })).body as { drift: number }).drift, 0);
  assert.equal((await callApi("PATCH", `/api/rules/${theirs.id}`, {
    headers: a.headers, raw: { body: JSON.stringify({ priority: 2 }), contentType: MERGE },
  })).status, 404);
  assert.equal((await callApi("DELETE", `/api/rules/${theirs.id}`, { headers: a.headers })).status, 404);
  assert.equal((await callApi("POST", "/api/rules", { headers: a.headers, json: { pattern: "x", category_id: b.cat.id } })).status, 404);
  assert.equal((await b.scope.store.rules.list()).length, 1);
});

/* khipu-private#418: a model's Rule is confirmed over HTTP, and the review list shows it first. */
test("CONFIRM A MODEL RULE: IT LEAVES THE REVIEW LIST, A DRY RUN DOES NOT CONFIRM, A STRANGER GETS 404", async () => {
  const { scope, cat, headers } = await owner(["khipu.rules.write", "khipu.rules.read", "khipu.transactions.read"]);
  const { createRule } = await import("@/services/rules");
  const made = await createRule(sessionContext(scope), {
    pattern: "coffee", categoryId: cat.id, priority: 60, marksInternal: false, author: "model", confirmed: false,
  });
  const id = made.rule.id;

  const before = await callApi("GET", "/api/review-groups", { headers });
  const queue = before.body as { model_rules: Array<{ rule_id: number; filed: Array<{ count: number }> }>; review_count: number };
  assert.deepEqual(queue.model_rules.map((m) => m.rule_id), [id]);
  assert.equal(queue.model_rules[0]!.filed[0]!.count, 1);
  assert.equal(queue.review_count, 1);

  const dry = await callApi("POST", `/api/rules/${id}/confirmations?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.equal((await scope.store.rules.find(id))!.confirmed, false);

  const r = await callApi("POST", `/api/rules/${id}/confirmations`, { headers });
  assert.equal(r.status, 200);
  assert.equal((r.body as { confirmed: boolean }).confirmed, true);
  const after = (await callApi("GET", "/api/review-groups", { headers })).body as typeof queue;
  assert.equal(after.model_rules.length, 0);
  assert.equal(after.review_count, 0);

  const other = await owner(["khipu.rules.write"]);
  assert.equal((await callApi("POST", `/api/rules/${id}/confirmations`, { headers: other.headers })).status, 404);
});
